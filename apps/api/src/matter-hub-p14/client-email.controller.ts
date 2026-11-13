import {
  BadGatewayException, ConflictException, Controller, Get, HttpCode, HttpException, Logger, NotFoundException, Param, Post, Put,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, chronologies, clientEmailDrafts, desc, eq, getDb, gt, matterLinks, matters, sessions, userEmailProfiles, type SQL,
} from '@edura/db';
import {
  ClientEmailRequestSchema, QueueClientEmailSchema, UpdateEmailProfileSchema,
  type ClientEmailDTO, type EmailProfileDTO, type OutlookClientDraftDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContentService, type ResolvedContent } from './content.service.js';
import { MatterLinksService } from './links.service.js';

type DraftRow = typeof clientEmailDrafts.$inferSelect;
const logger = new Logger('ClientEmail');

/**
 * Phase 14 — M: client-email mode. From an answer, draft, agent output, document, research memo or finding, produce a
 * client-ready email (plain language, no internal reasoning, document references instead of citation markers, the
 * user's sign-off, names from the matter). The email can be copied, opened in the mail client, or queued for the
 * paired Outlook add-in, which lists pending emails and inserts them into a new Outlook draft.
 */
@Controller()
export class ClientEmailController {
  constructor(
    private readonly audit: AuditService,
    private readonly content: ContentService,
    private readonly links: MatterLinksService,
  ) {}

  private async paired(auth: AuthContext): Promise<boolean> {
    const [s] = await getDb().select({ id: sessions.id }).from(sessions)
      .where(and(eq(sessions.userId, auth.user.id), eq(sessions.workspaceId, auth.workspace.id), eq(sessions.client, 'addin'), gt(sessions.expiresAt, new Date())))
      .limit(1);
    return !!s;
  }

  private async savedSignOff(auth: AuthContext): Promise<string> {
    const [p] = await getDb().select().from(userEmailProfiles)
      .where(and(eq(userEmailProfiles.userId, auth.user.id), eq(userEmailProfiles.workspaceId, auth.workspace.id))).limit(1);
    return p?.signOff ?? '';
  }

  /** The matter whose client the email is for: the one given (must be visible), else one the source item is linked to. */
  private async matterFor(auth: AuthContext, matterId: string | null | undefined, src: ResolvedContent): Promise<typeof matters.$inferSelect | null> {
    if (matterId) return (await this.links.matters.matter(auth, matterId, 'view')).matter;
    if (!src.item) return null;
    const ids = new Set<string>();
    if (src.nativeMatterId) ids.add(src.nativeMatterId);
    const conds: SQL[] = [and(eq(matterLinks.resourceType, src.item.type), eq(matterLinks.resourceId, src.item.id))!];
    for (const r of await getDb().select({ matterId: matterLinks.matterId }).from(matterLinks)
      .where(and(eq(matterLinks.workspaceId, auth.workspace.id), ...conds)).orderBy(desc(matterLinks.createdAt)).limit(5)) ids.add(r.matterId);
    if (src.item.type === 'chronology') {
      const [c] = await getDb().select({ m: chronologies.matterId }).from(chronologies).where(eq(chronologies.id, src.item.id)).limit(1);
      if (c?.m) ids.add(c.m);
    }
    for (const id of ids) {
      const got = await this.links.matters.matter(auth, id, 'view').catch(() => null);
      if (got) return got.matter;
    }
    return null;
  }

  @AllowViewer()
  @Post('client-email')
  @HttpCode(200)
  async create(@Auth() auth: AuthContext, @ZBody(ClientEmailRequestSchema) body: z.infer<typeof ClientEmailRequestSchema>): Promise<ClientEmailDTO> {
    const src = await this.content.resolve(auth, body.source);
    const matter = await this.matterFor(auth, body.matterId, src);
    const signOff = (body.signOff ?? (await this.savedSignOff(auth))).trim() || ai().defaultSignOff(auth.user.name);
    let email: { subject: string; body: string; references: string[] };
    try {
      email = await ai().draftClientEmail({
        workspaceId: auth.workspace.id, userId: auth.user.id, title: src.title, markdown: src.markdown, citations: src.citations,
        senderName: auth.user.name, signOff, recipientName: body.recipientName ?? null, clientName: matter?.clientName ?? null,
        matterName: matter?.name ?? null, matterId: matter?.id ?? null,
      });
    } catch (err) {
      const status = (err as { status?: unknown }).status;
      if (typeof status === 'number' && status >= 400 && status < 500) throw new HttpException((err as Error).message, status);
      logger.error(`client email failed: ${(err as Error).stack ?? err}`);
      throw new BadGatewayException('Could not draft the email right now. Please try again.');
    }
    const outlookPaired = await this.paired(auth);
    const queue = body.sendToOutlook && outlookPaired;
    const [row] = await getDb().insert(clientEmailDrafts).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, matterId: matter?.id ?? null, sourceKind: body.source.kind, sourceId: src.sourceId,
      toAddress: body.to ?? '', subject: email.subject, body: email.body, status: queue ? 'pending' : 'created',
    }).returning();
    await this.audit.log(auth, 'client_email.create', { type: 'client_email', id: row!.id }, {
      sourceKind: body.source.kind, sourceId: src.sourceId, matterId: matter?.id ?? null, queuedForOutlook: queue,
    });
    return {
      id: row!.id, subject: email.subject, body: email.body, to: body.to ?? '', references: email.references.map((label) => ({ label })),
      signOff, outlookPaired, queuedForOutlook: queue,
    };
  }

  /** Queue an (edited) email for the paired Outlook add-in. */
  @AllowViewer()
  @Post('client-email/:id/outlook')
  @HttpCode(200)
  async queue(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(QueueClientEmailSchema) body: z.infer<typeof QueueClientEmailSchema>): Promise<OutlookClientDraftDTO> {
    const row = await this.own(auth, id);
    if (!(await this.paired(auth))) throw new ConflictException('Connect the Outlook add-in first (Settings → Add-ins)');
    const [u] = await getDb().update(clientEmailDrafts).set({ subject: body.subject, body: body.body, toAddress: body.to, status: 'pending', deliveredAt: null })
      .where(eq(clientEmailDrafts.id, row.id)).returning();
    await this.audit.log(auth, 'client_email.deliver', { type: 'client_email', id: row.id }, { op: 'queue' });
    return this.outlookDto(u!);
  }

  @AllowViewer()
  @Get('client-email/profile')
  async profile(@Auth() auth: AuthContext): Promise<EmailProfileDTO> {
    return { signOff: await this.savedSignOff(auth), defaultSignOff: ai().defaultSignOff(auth.user.name), outlookPaired: await this.paired(auth) };
  }

  @AllowViewer()
  @Put('client-email/profile')
  async saveProfile(@Auth() auth: AuthContext, @ZBody(UpdateEmailProfileSchema) body: z.infer<typeof UpdateEmailProfileSchema>): Promise<EmailProfileDTO> {
    const signOff = body.signOff.replace(/\r\n/g, '\n').trim();
    await getDb().insert(userEmailProfiles).values({ userId: auth.user.id, workspaceId: auth.workspace.id, signOff })
      .onConflictDoUpdate({ target: [userEmailProfiles.userId, userEmailProfiles.workspaceId], set: { signOff, updatedAt: new Date() } });
    await this.audit.log(auth, 'email.profile_update', { type: 'user', id: auth.user.id }, { signOff: signOff.length > 0 });
    return this.profile(auth);
  }

  // ───────────────────────── Outlook add-in ─────────────────────────

  /** Client emails waiting for the Outlook add-in (newest first). */
  @AllowViewer()
  @Get('addin/outlook/client-emails')
  async pending(@Auth() auth: AuthContext): Promise<OutlookClientDraftDTO[]> {
    const rows = await getDb().select().from(clientEmailDrafts)
      .where(and(eq(clientEmailDrafts.workspaceId, auth.workspace.id), eq(clientEmailDrafts.userId, auth.user.id), eq(clientEmailDrafts.status, 'pending')))
      .orderBy(desc(clientEmailDrafts.createdAt)).limit(20);
    return rows.map((r) => this.outlookDto(r));
  }

  /** The add-in inserted the email into an Outlook draft (or the user dismissed it there). */
  @AllowViewer()
  @Post('addin/outlook/client-emails/:id/:outcome')
  @HttpCode(200)
  async delivered(@Auth() auth: AuthContext, @Param('id') id: string, @Param('outcome') outcome: string): Promise<OutlookClientDraftDTO> {
    if (outcome !== 'delivered' && outcome !== 'dismissed') throw new NotFoundException('Not found');
    const row = await this.own(auth, id);
    const [u] = await getDb().update(clientEmailDrafts).set({ status: outcome, deliveredAt: outcome === 'delivered' ? new Date() : null })
      .where(eq(clientEmailDrafts.id, row.id)).returning();
    await this.audit.log(auth, 'client_email.deliver', { type: 'client_email', id: row.id }, { op: outcome });
    return this.outlookDto(u!);
  }

  private async own(auth: AuthContext, id: string): Promise<DraftRow> {
    assertUuid(id, 'Email');
    const [row] = await getDb().select().from(clientEmailDrafts)
      .where(and(eq(clientEmailDrafts.id, id), eq(clientEmailDrafts.workspaceId, auth.workspace.id), eq(clientEmailDrafts.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Email not found');
    return row;
  }

  private outlookDto(r: DraftRow): OutlookClientDraftDTO {
    return { id: r.id, subject: r.subject, body: r.body, to: r.toAddress, createdAt: r.createdAt.toISOString(), status: r.status };
  }
}
