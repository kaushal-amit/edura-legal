import { BadGatewayException, BadRequestException, Controller, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Post } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { and, desc, eq, getDb, inArray, mailboxConnections, mailFilings, mailTriageItems, matters, projects, isNull } from '@edura/db';
import { enqueueMail } from '@edura/queue';
import {
  AddinEmailSchema, TriageApplySchema, TriageRunSchema,
  type TriageItemDTO, type TriageResultDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

const logger = new Logger('OutlookP7');
type ItemRow = typeof mailTriageItems.$inferSelect;
interface Target { kind: 'matter' | 'project'; id: string; name: string; hint?: string; projectId: string }

/**
 * Phase 7 F4: Outlook agent actions beyond the add-in's per-email routes (`/addin/outlook/save`, `/draft-reply`):
 * "triage my inbox" over the user's Phase 5 mailbox connections, and a project suggestion for the open email.
 * Filing reuses the Phase 5 filing pipeline (mail_filings + worker), so attachments land in the chosen project.
 */
@Controller('outlook-p7')
export class OutlookP7Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async gate(auth: AuthContext): Promise<void> {
    if (auth.role === 'viewer' || auth.role === 'guest') throw new ForbiddenException('Your role cannot file email');
    if (!(await ai().featureEnabled(auth.workspace.id, auth.user.id, 'outlook_agents'))) throw new ForbiddenException('Outlook agents are turned off for your workspace');
  }

  /** Matters and projects the caller may file into (edit access), newest first. */
  private async targets(auth: AuthContext): Promise<Target[]> {
    const db = getDb();
    const ok = async (projectId: string) => this.access.project(auth, projectId, 'edit').then(() => true, () => false);
    const out: Target[] = [];
    const ms = await db.select().from(matters).where(and(eq(matters.workspaceId, auth.workspace.id), inArray(matters.status, ['open', 'on_hold']))).orderBy(desc(matters.updatedAt)).limit(60);
    const checks = await Promise.all(ms.map((m) => (m.projectId ? ok(m.projectId) : Promise.resolve(false))));
    ms.forEach((m, i) => {
      if (checks[i]) out.push({ kind: 'matter', id: m.id, name: m.name, hint: [m.clientName, m.matterNumber].filter(Boolean).join(' '), projectId: m.projectId! });
    });
    const ps = await db.select().from(projects).where(and(eq(projects.workspaceId, auth.workspace.id), isNull(projects.deletedAt))).orderBy(desc(projects.updatedAt)).limit(80);
    const pchecks = await Promise.all(ps.map((p) => ok(p.id)));
    ps.forEach((p, i) => { if (pchecks[i]) out.push({ kind: 'project', id: p.id, name: p.name, hint: p.description.slice(0, 100), projectId: p.id }); });
    return out;
  }

  private async dtos(rows: ItemRow[]): Promise<TriageItemDTO[]> {
    const db = getDb();
    const pIds = [...new Set(rows.map((r) => r.suggestedProjectId).filter((x): x is string => !!x))];
    const mIds = [...new Set(rows.map((r) => r.suggestedMatterId).filter((x): x is string => !!x))];
    const pn = new Map(pIds.length ? (await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, pIds))).map((p) => [p.id, p.name]) : []);
    const mn = new Map(mIds.length ? (await db.select({ id: matters.id, name: matters.name }).from(matters).where(inArray(matters.id, mIds))).map((p) => [p.id, p.name]) : []);
    return rows.map((r) => ({
      id: r.id, runId: r.runId, connectionId: r.connectionId, threadId: r.threadId, subject: r.subject, from: r.fromName, snippet: r.snippet,
      suggestion: r.suggestedMatterId ? { kind: 'matter', id: r.suggestedMatterId, name: mn.get(r.suggestedMatterId) ?? 'Matter' }
        : r.suggestedProjectId ? { kind: 'project', id: r.suggestedProjectId, name: pn.get(r.suggestedProjectId) ?? 'Project' }
          : { kind: 'none', id: null, name: null },
      confidence: r.confidence as TriageItemDTO['confidence'], reason: r.reason, status: r.status, filingId: r.filingId,
    }));
  }

  /** Classify the most recent threads of a connected mailbox by matter / project. Nothing is filed until the user applies a row. */
  @Post('triage')
  @HttpCode(200)
  async triage(@Auth() auth: AuthContext, @ZBody(TriageRunSchema) body: z.infer<typeof TriageRunSchema>): Promise<TriageResultDTO> {
    await this.gate(auth);
    const db = getDb();
    const [conn] = await db.select().from(mailboxConnections)
      .where(and(eq(mailboxConnections.id, body.connectionId), eq(mailboxConnections.workspaceId, auth.workspace.id), eq(mailboxConnections.userId, auth.user.id))).limit(1);
    if (!conn) throw new NotFoundException('Mailbox not found');
    if (conn.status !== 'active') throw new BadRequestException('Reconnect this mailbox first');
    let list: Awaited<ReturnType<ReturnType<ReturnType<typeof ai>['mailClientFor']>['listThreads']>>;
    try {
      list = await ai().mailClientFor(conn).listThreads({ q: body.q, limit: body.limit });
    } catch (e) {
      const err = e as Error & { reconnect?: boolean };
      if (err.name === 'DmsAuthError') throw new BadRequestException(err.reconnect ? 'The mailbox connection has expired. Reconnect it in Settings → Mailboxes.' : err.message);
      if (err.name === 'DmsProviderError') throw new BadGatewayException(`The mail provider returned an error: ${err.message.slice(0, 200)}`);
      throw e;
    }
    const ids = list.threads.map((t) => t.id);
    const filed = new Set(ids.length ? (await db.select({ t: mailFilings.threadId }).from(mailFilings)
      .where(and(eq(mailFilings.connectionId, conn.id), inArray(mailFilings.threadId, ids), eq(mailFilings.status, 'filed')))).map((r) => r.t) : []);
    const threads = list.threads.filter((t) => !filed.has(t.id));
    const targets = await this.targets(auth);
    let classes: Awaited<ReturnType<ReturnType<typeof ai>['classifyMailThreads']>>;
    try {
      classes = await ai().classifyMailThreads({
        workspaceId: auth.workspace.id, userId: auth.user.id, allowedModelTiers: auth.workspace.settings?.allowedModelTiers,
        threads: threads.map((t) => ({ id: t.id, subject: t.subject, from: t.from, snippet: t.snippet })), targets,
      });
    } catch (e) {
      logger.error(`triage classification failed: ${(e as Error).stack ?? e}`);
      throw new BadGatewayException('The assistant could not sort the inbox. Please try again.');
    }
    const byThread = new Map(classes.map((c) => [c.threadId, c]));
    const targetById = new Map(targets.map((t) => [t.id, t]));
    const runId = randomUUID();
    const values = threads.map((t) => {
      const c = byThread.get(t.id);
      const target = c?.targetId ? targetById.get(c.targetId) : undefined;
      return {
        workspaceId: auth.workspace.id, userId: auth.user.id, connectionId: conn.id, runId, threadId: t.id,
        subject: t.subject.slice(0, 500), fromName: t.from.slice(0, 200), snippet: t.snippet.slice(0, 400),
        suggestedMatterId: target?.kind === 'matter' ? target.id : null,
        suggestedProjectId: target ? target.projectId : null,
        confidence: target ? (c?.confidence ?? 'low') : 'low', reason: (c?.reason ?? '').slice(0, 300),
        metadata: { skippedFiled: filed.size },
      };
    });
    // A matter suggestion also records the matter's project; the DTO reads the matter first.
    const rows = values.length ? await db.insert(mailTriageItems).values(values).returning() : [];
    await this.audit.log(auth, 'outlook.triage', { type: 'mailbox_connection', id: conn.id }, { runId, scanned: threads.length, matched: rows.filter((r) => r.suggestedProjectId).length });
    return { runId, items: await this.dtos(rows), scanned: threads.length };
  }

  @Get('triage/:runId')
  async run(@Auth() auth: AuthContext, @Param('runId') runId: string): Promise<TriageResultDTO> {
    assertUuid(runId, 'Triage run');
    const rows = await getDb().select().from(mailTriageItems)
      .where(and(eq(mailTriageItems.runId, runId), eq(mailTriageItems.userId, auth.user.id), eq(mailTriageItems.workspaceId, auth.workspace.id)));
    return { runId, items: await this.dtos(rows), scanned: rows.length };
  }

  private async item(auth: AuthContext, id: string): Promise<ItemRow> {
    assertUuid(id, 'Triage item');
    const [row] = await getDb().select().from(mailTriageItems)
      .where(and(eq(mailTriageItems.id, id), eq(mailTriageItems.userId, auth.user.id), eq(mailTriageItems.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Triage item not found');
    return row;
  }

  /** Apply one row: file the thread (.eml + attachments) into the suggested (or overridden) matter / project. */
  @Post('triage/items/:itemId/apply')
  @HttpCode(202)
  async apply(@Auth() auth: AuthContext, @Param('itemId') itemId: string, @ZBody(TriageApplySchema) body: z.infer<typeof TriageApplySchema>): Promise<TriageItemDTO> {
    await this.gate(auth);
    const item = await this.item(auth, itemId);
    if (item.status === 'applied') throw new BadRequestException('Already filed');
    const db = getDb();
    const matterId = body.projectId ? null : (body.matterId ?? item.suggestedMatterId);
    let projectId: string | null = body.matterId || body.projectId ? (body.projectId ?? null) : item.suggestedProjectId;
    if (body.projectId && body.matterId) throw new BadRequestException('Choose a matter or a Vault project');
    if (matterId) {
      const [m] = await db.select().from(matters).where(and(eq(matters.id, matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
      if (!m) throw new NotFoundException('Matter not found');
      await this.access.resource(auth, 'matter', m.id, m.ownerId, 'view', 'Matter');
      if (!m.projectId) throw new BadRequestException('This matter has no Vault project yet. Choose a project instead.');
      projectId = m.projectId;
    }
    if (!projectId) throw new BadRequestException('There is no suggestion to apply. Choose a project or matter.');
    await this.access.project(auth, projectId, 'edit');
    const [conn] = await db.select().from(mailboxConnections)
      .where(and(eq(mailboxConnections.id, item.connectionId), eq(mailboxConnections.userId, auth.user.id), eq(mailboxConnections.workspaceId, auth.workspace.id))).limit(1);
    if (!conn || conn.status !== 'active') throw new BadRequestException('Reconnect this mailbox first');
    const [filing] = await db.insert(mailFilings).values({
      connectionId: conn.id, messageId: item.threadId, threadId: item.threadId, subject: item.subject.slice(0, 500), projectId, matterId,
      fileIds: [], filedBy: auth.user.id, status: 'queued', metadata: { includeAttachments: body.includeAttachments, source: 'triage', triageItemId: item.id },
    }).returning();
    const [updated] = await db.update(mailTriageItems).set({ status: 'applied', filingId: filing!.id, suggestedProjectId: projectId, suggestedMatterId: matterId }).where(eq(mailTriageItems.id, item.id)).returning();
    await this.audit.log(auth, 'outlook.triage_apply', { type: 'mail_filing', id: filing!.id }, { projectId, matterId, triageItemId: item.id });
    try { await enqueueMail({ action: 'file', connectionId: conn.id, filingId: filing!.id }); } catch { logger.warn(`filing ${filing!.id} could not be queued; the tick will run it`); }
    return (await this.dtos([updated!]))[0]!;
  }

  @Post('triage/items/:itemId/dismiss')
  @HttpCode(200)
  async dismiss(@Auth() auth: AuthContext, @Param('itemId') itemId: string): Promise<TriageItemDTO> {
    const item = await this.item(auth, itemId);
    if (item.status === 'applied') throw new BadRequestException('Already filed');
    const [row] = await getDb().update(mailTriageItems).set({ status: 'dismissed' }).where(eq(mailTriageItems.id, item.id)).returning();
    return (await this.dtos([row!]))[0]!;
  }

  /** Which matter or project does the open email belong to? (Pre-selects the project in the pane's "Save to Vault".) */
  @Post('suggest-project')
  @HttpCode(200)
  async suggest(@Auth() auth: AuthContext, @ZBody(AddinEmailSchema) email: z.infer<typeof AddinEmailSchema>): Promise<{ kind: 'matter' | 'project' | 'none'; matterId: string | null; projectId: string | null; name: string | null; confidence: string; reason: string }> {
    await this.gate(auth);
    const targets = await this.targets(auth);
    const [c] = await ai().classifyMailThreads({
      workspaceId: auth.workspace.id, userId: auth.user.id, allowedModelTiers: auth.workspace.settings?.allowedModelTiers, targets,
      threads: [{ id: 'current', subject: email.subject, from: email.from, snippet: email.body.slice(0, 400) }],
    });
    const t = c?.targetId ? targets.find((x) => x.id === c.targetId) : undefined;
    return t
      ? { kind: t.kind, matterId: t.kind === 'matter' ? t.id : null, projectId: t.projectId, name: t.name, confidence: c!.confidence, reason: c!.reason }
      : { kind: 'none', matterId: null, projectId: null, name: null, confidence: 'low', reason: c?.reason ?? 'No clear match.' };
  }
}
