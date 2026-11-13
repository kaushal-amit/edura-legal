// Phase 13 — A1: copyable invite links. Admins pick the role and expiry (single use or until expiry); the link works
// without email delivery for the invitation itself. Joining still follows the verified-email rule (Phase 11 — S1):
// a signup or sign-in through a link records a pending redemption, accepted when the address is verified.
import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import {
  and, desc, eq, getDb, gt, inArray, inviteLinkRedemptions, inviteLinks, isNull, memberships, or, sessions, sql, ssoConfigs, users, workspaces,
} from '@edura/db';
import {
  CreateInviteLinkSchema, InviteLinkTokenSchema, type CreatedInviteLinkDTO, type InviteLinkAcceptDTO, type InviteLinkDTO,
  type InviteLinkPreviewDTO, type InviteLinkRole,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { assertUuid } from '../common/access.service.js';
import { hashToken, sessionTokenFrom } from '../common/guards.js';
import { AllowViewer, Auth, Public, Roles, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { webOrigin } from '../sso/identity.js';
import { assertAuthLimit } from '../security-p8/auth-limits.js';
import { isEmailVerified, setLandingWorkspace, type JoinedWorkspace } from '../auth/email-verification.js';
import { startSession } from '../auth/session.js';
import { mfaEnabled, mfaRow, workspaceRequiresMfa } from '../security-p8/mfa.service.js';
import { oidcEnforcedDomains } from '../sso/oidc.js';
import { emailDomain } from '../sso/identity.js';

type LinkRow = typeof inviteLinks.$inferSelect;
const MAX_ACTIVE_LINKS = 50;

/** true when the workspace enforces SSO (SAML or OIDC) for this email's domain: a password account may not join it. */
export async function ssoEnforcedForEmail(workspaceId: string, email: string): Promise<boolean> {
  const domain = emailDomain(email);
  if (!domain) return false;
  const [saml] = await getDb().select().from(ssoConfigs).where(eq(ssoConfigs.workspaceId, workspaceId)).limit(1);
  if (saml && saml.enabled && saml.enforced && (saml.emailDomains ?? []).includes(domain)) return true;
  return (await oidcEnforcedDomains([workspaceId])).get(workspaceId)?.includes(domain) ?? false;
}

export const hashInviteToken = (token: string): string => createHash('sha256').update(`edura-invite:${token}`).digest('hex');

function stateOf(l: LinkRow, now = Date.now()): InviteLinkDTO['state'] {
  if (l.revokedAt) return 'revoked';
  if (l.maxUses != null && l.useCount >= l.maxUses) return 'used';
  if (l.expiresAt.getTime() <= now) return 'expired';
  return 'active';
}

/** The link for a token if it can still be used, with its workspace's name. */
export async function findUsableInviteLink(token: string): Promise<{ link: LinkRow; workspaceName: string } | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const [row] = await getDb().select({ link: inviteLinks, name: workspaces.name }).from(inviteLinks)
    .innerJoin(workspaces, eq(workspaces.id, inviteLinks.workspaceId))
    .where(eq(inviteLinks.tokenHash, hashInviteToken(token))).limit(1);
  if (!row || stateOf(row.link) !== 'active') return null;
  return { link: row.link, workspaceName: row.name };
}

/** Records that this person came through the link; the join happens once their email address is verified. */
export async function recordInviteRedemption(linkId: string, userId: string): Promise<void> {
  await getDb().insert(inviteLinkRedemptions).values({ linkId, userId, status: 'pending' }).onConflictDoNothing();
}

/** Users with a redemption still waiting for email verification. */
export async function hasPendingInviteRedemption(userId: string): Promise<boolean> {
  const [r] = await getDb().select({ id: inviteLinkRedemptions.linkId }).from(inviteLinkRedemptions)
    .where(and(eq(inviteLinkRedemptions.userId, userId), eq(inviteLinkRedemptions.status, 'pending'))).limit(1);
  return !!r;
}

/**
 * Accepts the person's pending invite-link redemptions (callers have established that the email is verified).
 * Each use is claimed atomically, so a single-use link admits one person even under concurrent joins.
 */
export async function acceptPendingInviteLinks(userId: string, email: string): Promise<JoinedWorkspace[]> {
  const db = getDb();
  const pending = await db.select({ r: inviteLinkRedemptions }).from(inviteLinkRedemptions)
    .where(and(eq(inviteLinkRedemptions.userId, userId), eq(inviteLinkRedemptions.status, 'pending')))
    .orderBy(inviteLinkRedemptions.createdAt);
  const joined: JoinedWorkspace[] = [];
  for (const { r } of pending) {
    const out = await db.transaction(async (tx) => {
      const [already] = await tx.select({ role: memberships.role }).from(memberships).innerJoin(inviteLinks, eq(inviteLinks.workspaceId, memberships.workspaceId))
        .where(and(eq(inviteLinks.id, r.linkId), eq(memberships.userId, userId))).limit(1);
      if (already) {
        await tx.update(inviteLinkRedemptions).set({ status: 'accepted', acceptedAt: new Date() })
          .where(and(eq(inviteLinkRedemptions.linkId, r.linkId), eq(inviteLinkRedemptions.userId, userId)));
        return null;
      }
      const [claimed] = await tx.update(inviteLinks).set({ useCount: sql`${inviteLinks.useCount} + 1` })
        .where(and(eq(inviteLinks.id, r.linkId), isNull(inviteLinks.revokedAt), gt(inviteLinks.expiresAt, new Date()),
          or(isNull(inviteLinks.maxUses), sql`${inviteLinks.useCount} < ${inviteLinks.maxUses}`)))
        .returning();
      await tx.update(inviteLinkRedemptions).set({ status: claimed ? 'accepted' : 'refused', acceptedAt: claimed ? new Date() : null })
        .where(and(eq(inviteLinkRedemptions.linkId, r.linkId), eq(inviteLinkRedemptions.userId, userId)));
      if (!claimed) return null;
      await tx.insert(memberships).values({ workspaceId: claimed.workspaceId, userId, role: claimed.role }).onConflictDoNothing();
      return claimed;
    });
    if (out) {
      const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, out.workspaceId)).limit(1);
      joined.push({ workspaceId: out.workspaceId, name: ws?.name ?? '', role: out.role });
      await db.execute(sql`insert into audit_events (workspace_id, user_id, action, resource_type, resource_id, metadata)
        values (${out.workspaceId}, ${userId}, 'invite_link.join', 'invite_link', ${out.id}, ${JSON.stringify({ role: out.role })}::jsonb)`);
    }
  }
  if (joined[0]) await setLandingWorkspace(userId, email, joined[0].workspaceId);
  return joined;
}

async function linkDTOs(rows: LinkRow[]): Promise<InviteLinkDTO[]> {
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const names = new Map((ids.length ? await getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : []).map((u) => [u.id, u.name]));
  return rows.map((l) => ({
    id: l.id, role: l.role as InviteLinkRole, singleUse: l.maxUses === 1, useCount: l.useCount, expiresAt: l.expiresAt.toISOString(),
    revokedAt: l.revokedAt?.toISOString() ?? null, createdAt: l.createdAt.toISOString(),
    createdByName: l.createdBy ? names.get(l.createdBy) ?? null : null, state: stateOf(l),
  }));
}

/** Owners and admins create, list and revoke invite links. */
@Controller('admin/invite-links')
@Roles('owner', 'admin')
export class InviteLinksAdminController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<InviteLinkDTO[]> {
    const rows = await getDb().select().from(inviteLinks).where(eq(inviteLinks.workspaceId, auth.workspace.id))
      .orderBy(desc(inviteLinks.createdAt)).limit(100);
    return linkDTOs(rows);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateInviteLinkSchema) body: z.infer<typeof CreateInviteLinkSchema>): Promise<CreatedInviteLinkDTO> {
    if (body.role === 'admin' && auth.role !== 'owner') throw new ForbiddenException('Only owners can create invite links for admins');
    const db = getDb();
    const [{ n }] = (await db.execute(sql`select count(*)::int as n from invite_links where workspace_id = ${auth.workspace.id}
      and revoked_at is null and expires_at > now() and (max_uses is null or use_count < max_uses)`)) as unknown as [{ n: number }];
    if (Number(n) >= MAX_ACTIVE_LINKS) throw new BadRequestException('Too many active invite links. Revoke some first.');
    const token = randomBytes(24).toString('base64url');
    const [row] = await db.insert(inviteLinks).values({
      workspaceId: auth.workspace.id, tokenHash: hashInviteToken(token), role: body.role, maxUses: body.singleUse ? 1 : null,
      createdBy: auth.user.id, expiresAt: new Date(Date.now() + body.expiresInDays * 86_400_000),
    }).returning();
    await this.audit.log(auth, 'invite_link.create', { type: 'invite_link', id: row!.id }, { role: body.role, singleUse: body.singleUse, expiresInDays: body.expiresInDays });
    const [link] = await linkDTOs([row!]);
    return { link: link!, token, url: `${webOrigin()}/signup?invite=${encodeURIComponent(token)}` };
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Invite link');
    const [row] = await getDb().update(inviteLinks).set({ revokedAt: new Date() })
      .where(and(eq(inviteLinks.id, id), eq(inviteLinks.workspaceId, auth.workspace.id), isNull(inviteLinks.revokedAt))).returning();
    if (!row) throw new NotFoundException('Invite link not found');
    await this.audit.log(auth, 'invite_link.revoke', { type: 'invite_link', id });
  }
}

/** The invitee's side: preview a link (public) and accept it when already signed in. */
@Controller('invite-links')
export class InviteLinksController {
  constructor(private readonly audit: AuditService) {}

  @Public()
  @Post('preview')
  @HttpCode(200)
  async preview(@ZBody(InviteLinkTokenSchema) body: z.infer<typeof InviteLinkTokenSchema>, @Req() req: Request): Promise<InviteLinkPreviewDTO> {
    await assertAuthLimit('verify', clientIp(req));
    const found = await findUsableInviteLink(body.token);
    return found ? { valid: true, workspaceName: found.workspaceName, role: found.link.role as InviteLinkRole } : { valid: false, workspaceName: null, role: null };
  }

  /** Signed in: joins now when the email is verified (and opens that workspace), otherwise after verification. */
  @Post('accept')
  @AllowViewer()
  @HttpCode(200)
  async accept(
    @Auth() auth: AuthContext, @ZBody(InviteLinkTokenSchema) body: z.infer<typeof InviteLinkTokenSchema>,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ): Promise<InviteLinkAcceptDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests join workspaces through a Space invitation');
    const found = await findUsableInviteLink(body.token);
    if (!found) throw new BadRequestException('This invite link has expired or is no longer valid.');
    const { link, workspaceName } = found;
    const [member] = await getDb().select({ role: memberships.role }).from(memberships)
      .where(and(eq(memberships.workspaceId, link.workspaceId), eq(memberships.userId, auth.user.id))).limit(1);
    if (member) return { joined: false, verificationRequired: false, signInRequired: false, workspaceId: link.workspaceId, workspaceName };
    await recordInviteRedemption(link.id, auth.user.id);
    if (!(await isEmailVerified(auth.user.id))) return { joined: false, verificationRequired: true, signInRequired: false, workspaceId: null, workspaceName };
    const joined = (await acceptPendingInviteLinks(auth.user.id, auth.user.email)).find((j) => j.workspaceId === link.workspaceId);
    if (!joined) throw new BadRequestException('This invite link has expired or is no longer valid.');
    // Open the workspace just joined, unless it needs SSO or a second factor first (then sign in again: login applies them).
    if ((joined.role !== 'owner' && await ssoEnforcedForEmail(link.workspaceId, auth.user.email))
      || mfaEnabled(await mfaRow(auth.user.id)) || await workspaceRequiresMfa(link.workspaceId)) {
      return { joined: true, verificationRequired: false, signInRequired: true, workspaceId: link.workspaceId, workspaceName };
    }
    const token = sessionTokenFrom(req);
    if (token) await getDb().delete(sessions).where(eq(sessions.id, hashToken(token)));
    await startSession(req, res, auth.user.id, link.workspaceId);
    return { joined: true, verificationRequired: false, signInRequired: false, workspaceId: link.workspaceId, workspaceName };
  }
}

