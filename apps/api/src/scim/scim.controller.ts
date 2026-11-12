import {
  Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Res, UseFilters, UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  and, asc, eq, getDb, groupMembers, groups, inArray, memberships, sessions, sql, ssoConfigs, users,
} from '@edura/db';
import type { WorkspaceRole } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { BillingLimitException, assertCapability, assertSeatAvailable } from '../billing/enforce.js'; // Phase 11 — B1
import { invalidateScreening } from '../common/screening.js';
import { beforeGroupDeleted, onGroupMembersChanged, onWorkspaceGroupsChanged } from '../sharing-p8/hooks.js'; // Phase 8 — P
import { Public } from '../common/types.js';
import { recomputeUserActive, scimBaseUrl, scimStateOf, updateScimUserState, type ScimUserState } from '../sso/identity.js';
import { ScimBearerGuard } from './scim.guard.js';
import { profileResource, readProfileKey, saveProfileAttrs, type ProfileChanges } from './scim-profile-p8.js'; // Phase 8 — M
import {
  SCIM_GROUP_SCHEMA, SCIM_LIST_SCHEMA, SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA,
  ScimError, ScimExceptionFilter, sendScim, type ScimContext, type ScimRequest,
} from './scim.http.js';

type UserRow = typeof users.$inferSelect;
type GroupRow = typeof groups.$inferSelect;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_COUNT = 200;
const DEFAULT_COUNT = 100;

// ───────────────────────── helpers ─────────────────────────

function ctxOf(req: ScimRequest): ScimContext {
  if (!req.scim) throw new ScimError(401, 'A valid SCIM bearer token is required');
  return req.scim;
}

/** `attr eq "value"` (the subset IdPs use for lookups). Attribute names are case-insensitive. */
export function parseScimFilter(filter: string | undefined, allowed: string[]): { attr: string; value: string } | null {
  if (filter === undefined || filter.trim() === '') return null;
  const m = /^\s*([A-Za-z][\w.]*)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(filter);
  const attr = m ? allowed.find((a) => a.toLowerCase() === m[1]!.toLowerCase()) : undefined;
  if (!m || !attr) {
    throw new ScimError(400, `Unsupported filter. Supported: ${allowed.map((a) => `${a} eq "…"`).join(', ')}`, 'invalidFilter');
  }
  return { attr, value: m[2]!.replace(/\\(["\\])/g, '$1') };
}

export function paginate(startIndexRaw: string | undefined, countRaw: string | undefined) {
  const s = Number.parseInt(startIndexRaw ?? '1', 10);
  const c = Number.parseInt(countRaw ?? String(DEFAULT_COUNT), 10);
  const startIndex = Number.isFinite(s) && s >= 1 ? s : 1;
  const count = Number.isFinite(c) ? Math.min(Math.max(c, 0), MAX_COUNT) : DEFAULT_COUNT;
  return { startIndex, count };
}

function listResponse(all: unknown[], startIndex: number, count: number) {
  const page = all.slice(startIndex - 1, startIndex - 1 + count);
  return { schemas: [SCIM_LIST_SCHEMA], totalResults: all.length, startIndex, itemsPerPage: page.length, Resources: page };
}

function toBool(v: unknown, field: string): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && /^(true|false)$/i.test(v.trim())) return v.trim().toLowerCase() === 'true';
  throw new ScimError(400, `${field} must be a boolean`, 'invalidValue');
}

function str(v: unknown, field: string, max = 512): string {
  if (typeof v !== 'string') throw new ScimError(400, `${field} must be a string`, 'invalidValue');
  const s = v.trim();
  if (s.length > max) throw new ScimError(400, `${field} is too long`, 'invalidValue');
  return s;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Changes to a User extracted from a POST/PUT body or PATCH operations. */
interface UserChanges {
  email?: string;
  name?: string;
  givenName?: string;
  familyName?: string;
  active?: boolean;
  externalId?: string | null;
  /** Phase 8 — M: job title, practice area, department. */
  profile?: ProfileChanges;
}

function emailFromEmails(v: unknown): string | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v.map(obj).filter((e) => typeof e.value === 'string');
  const pick = list.find((e) => e.primary === true || e.primary === 'true') ?? list.find((e) => e.type === 'work') ?? list[0];
  return pick ? String(pick.value).trim().toLowerCase() : undefined;
}

/** Reads User attributes from a resource-shaped object (POST/PUT body, or a PATCH value without path). */
function changesFromResource(body: Record<string, unknown>, into: UserChanges = {}): UserChanges {
  for (const [rawKey, value] of Object.entries(body)) {
    const key = rawKey.toLowerCase();
    if (readProfileKey(key, value, (into.profile ??= {}))) continue; // Phase 8 — M
    if (key === 'username') into.email = str(value, 'userName', 320).toLowerCase();
    else if (key === 'displayname') into.name = str(value, 'displayName', 120);
    else if (key === 'active') into.active = toBool(value, 'active');
    else if (key === 'externalid') into.externalId = value === null ? null : str(value, 'externalId', 512);
    else if (key === 'name') {
      const n = obj(value);
      if (typeof n.formatted === 'string' && n.formatted.trim()) into.name ??= str(n.formatted, 'name.formatted', 120);
      if (typeof n.givenName === 'string') into.givenName = str(n.givenName, 'name.givenName', 120);
      if (typeof n.familyName === 'string') into.familyName = str(n.familyName, 'name.familyName', 120);
    } else if (key === 'name.givenname') into.givenName = str(value, 'name.givenName', 120);
    else if (key === 'name.familyname') into.familyName = str(value, 'name.familyName', 120);
    else if (key === 'name.formatted') into.name = str(value, 'name.formatted', 120);
    else if (key === 'emails') {
      const e = emailFromEmails(value);
      if (e && !into.email) into.email = e;
    }
  }
  return into;
}

function displayNameFrom(c: UserChanges): string | undefined {
  if (c.name) return c.name;
  const joined = [c.givenName, c.familyName].filter(Boolean).join(' ').trim();
  return joined || undefined;
}

interface PatchOp { op: string; path?: string; value?: unknown }

function patchOps(body: unknown): PatchOp[] {
  const b = obj(body);
  const schemas = Array.isArray(b.schemas) ? b.schemas : [];
  if (!schemas.includes(SCIM_PATCH_SCHEMA)) throw new ScimError(400, `PATCH requires the ${SCIM_PATCH_SCHEMA} schema`, 'invalidSyntax');
  const ops = b.Operations ?? b.operations;
  if (!Array.isArray(ops) || ops.length === 0) throw new ScimError(400, 'Operations must be a non-empty array', 'invalidSyntax');
  if (ops.length > 1000) throw new ScimError(400, 'Too many operations', 'tooMany');
  return ops.map((o) => {
    const op = obj(o);
    const name = typeof op.op === 'string' ? op.op.toLowerCase() : '';
    if (!['add', 'replace', 'remove'].includes(name)) throw new ScimError(400, `Unsupported PATCH op "${String(op.op)}"`, 'invalidSyntax');
    return { op: name, path: typeof op.path === 'string' ? op.path.trim() : undefined, value: op.value };
  });
}

// ───────────────────────── controller ─────────────────────────

/**
 * SCIM 2.0 (RFC 7643/7644 subset). Public for the session guard; authenticated by ScimBearerGuard.
 * Every operation is scoped to the token's workspace: users are those with a membership there and
 * groups are that workspace's groups.
 */
@Public()
@Controller('scim/v2')
@UseGuards(ScimBearerGuard)
@UseFilters(ScimExceptionFilter)
export class ScimController {
  constructor(private readonly audit: AuditService) {}

  private log(ctx: ScimContext, type: 'user' | 'group', id: string, op: string, extra: Record<string, unknown> = {}) {
    return this.audit.log({ user: ctx.actor, workspace: ctx.workspace, ip: ctx.ip }, 'scim.provision', { type, id }, { op, tokenId: ctx.tokenId, ...extra });
  }

  // ───────────── discovery ─────────────

  @Get('ServiceProviderConfig')
  serviceProviderConfig(@Res() res: Response): void {
    sendScim(res, 200, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      documentationUri: 'https://datatracker.ietf.org/doc/html/rfc7644',
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: MAX_COUNT },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{
        type: 'oauthbearertoken', name: 'Bearer token', primary: true,
        description: 'Authentication with a workspace SCIM token created in Settings → SSO & SCIM',
      }],
      meta: { resourceType: 'ServiceProviderConfig', location: `${scimBaseUrl()}/ServiceProviderConfig` },
    });
  }

  @Get('ResourceTypes')
  resourceTypes(@Res() res: Response): void {
    const types = [
      { id: 'User', name: 'User', endpoint: '/Users', schema: SCIM_USER_SCHEMA, description: 'Workspace member' },
      { id: 'Group', name: 'Group', endpoint: '/Groups', schema: SCIM_GROUP_SCHEMA, description: 'Workspace group' },
    ].map((t) => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], ...t,
      meta: { resourceType: 'ResourceType', location: `${scimBaseUrl()}/ResourceTypes/${t.id}` },
    }));
    sendScim(res, 200, listResponse(types, 1, types.length));
  }

  @Get('Schemas')
  schemas(@Res() res: Response): void {
    const attr = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
      name, type, multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...extra,
    });
    const list = [
      {
        id: SCIM_USER_SCHEMA, name: 'User', description: 'User account',
        attributes: [
          attr('userName', 'string', { required: true, uniqueness: 'server' }),
          attr('name', 'complex', { subAttributes: [attr('formatted', 'string'), attr('givenName', 'string'), attr('familyName', 'string')] }),
          attr('displayName', 'string'),
          attr('emails', 'complex', { multiValued: true, subAttributes: [attr('value', 'string'), attr('type', 'string'), attr('primary', 'boolean')] }),
          attr('active', 'boolean'),
          attr('groups', 'complex', { multiValued: true, mutability: 'readOnly', subAttributes: [attr('value', 'string'), attr('display', 'string')] }),
        ],
      },
      {
        id: SCIM_GROUP_SCHEMA, name: 'Group', description: 'Group',
        attributes: [
          attr('displayName', 'string', { required: true }),
          attr('members', 'complex', { multiValued: true, subAttributes: [attr('value', 'string'), attr('display', 'string')] }),
        ],
      },
    ].map((s) => ({ ...s, meta: { resourceType: 'Schema', location: `${scimBaseUrl()}/Schemas/${s.id}` } }));
    sendScim(res, 200, listResponse(list, 1, list.length));
  }

  // ───────────── Users ─────────────

  private async workspaceState(workspaceId: string) {
    const [row] = await getDb().select({ metadata: ssoConfigs.metadata, defaultRole: ssoConfigs.defaultRole })
      .from(ssoConfigs).where(eq(ssoConfigs.workspaceId, workspaceId)).limit(1);
    return { state: scimStateOf(row?.metadata), defaultRole: (row?.defaultRole ?? 'member') as WorkspaceRole };
  }

  private async members(workspaceId: string, userIds?: string[]) {
    const where = userIds
      ? and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, userIds))
      : eq(memberships.workspaceId, workspaceId);
    return getDb().select({ user: users, role: memberships.role, joinedAt: memberships.createdAt }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(where)
      .orderBy(asc(memberships.createdAt), asc(users.id));
  }

  private async userGroups(workspaceId: string, userIds: string[]) {
    const map = new Map<string, { value: string; display: string; $ref: string }[]>();
    if (userIds.length === 0) return map;
    const rows = await getDb().select({ userId: groupMembers.userId, id: groups.id, name: groups.name }).from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(and(eq(groups.workspaceId, workspaceId), inArray(groupMembers.userId, userIds)));
    for (const r of rows) {
      const list = map.get(r.userId) ?? [];
      list.push({ value: r.id, display: r.name, $ref: `${scimBaseUrl()}/Groups/${r.id}` });
      map.set(r.userId, list);
    }
    return map;
  }

  private userResource(
    u: UserRow, joinedAt: Date, st: ScimUserState | undefined,
    grps: { value: string; display: string; $ref: string }[],
  ) {
    const [given, ...rest] = u.name.split(' ');
    return {
      schemas: [SCIM_USER_SCHEMA],
      id: u.id,
      ...(st?.externalId ? { externalId: st.externalId } : {}),
      userName: u.email,
      name: { formatted: u.name, givenName: given ?? '', familyName: rest.join(' ') },
      displayName: u.name,
      emails: [{ value: u.email, type: 'work', primary: true }],
      active: u.active && st?.inactive !== true,
      groups: grps,
      meta: {
        resourceType: 'User',
        created: (joinedAt < u.createdAt ? joinedAt : u.createdAt).toISOString(),
        lastModified: joinedAt.toISOString(),
        location: `${scimBaseUrl()}/Users/${u.id}`,
      },
    };
  }

  private async userById(ctx: ScimContext, id: string) {
    if (!UUID_RE.test(id)) throw new ScimError(404, `User ${id} not found`);
    const [m] = await this.members(ctx.workspace.id, [id]);
    if (!m) throw new ScimError(404, `User ${id} not found`);
    return m;
  }

  private async renderUser(ctx: ScimContext, id: string) {
    const m = await this.userById(ctx, id);
    const { state } = await this.workspaceState(ctx.workspace.id);
    const g = await this.userGroups(ctx.workspace.id, [id]);
    return { ...this.userResource(m.user, m.joinedAt, state.users[id], g.get(id) ?? []), ...(await profileResource(ctx.workspace.id, id)) };
  }

  @Get('Users')
  async listUsers(
    @Req() req: ScimRequest, @Res() res: Response,
    @Query('filter') filter?: string, @Query('startIndex') startIndex?: string, @Query('count') count?: string,
  ): Promise<void> {
    const ctx = ctxOf(req);
    const f = parseScimFilter(filter, ['userName', 'externalId', 'id', 'emails.value', 'emails']);
    const page = paginate(startIndex, count);
    const { state } = await this.workspaceState(ctx.workspace.id);
    let rows = await this.members(ctx.workspace.id);
    if (f) {
      const v = f.value.toLowerCase();
      rows = rows.filter((r) => {
        if (f.attr === 'userName' || f.attr === 'emails.value' || f.attr === 'emails') return r.user.email.toLowerCase() === v;
        if (f.attr === 'id') return r.user.id === f.value;
        return (state.users[r.user.id]?.externalId ?? null) === f.value; // externalId is caseExact
      });
    }
    const pageRows = rows.slice(page.startIndex - 1, page.startIndex - 1 + page.count);
    const g = await this.userGroups(ctx.workspace.id, pageRows.map((r) => r.user.id));
    const resources = pageRows.map((r) => this.userResource(r.user, r.joinedAt, state.users[r.user.id], g.get(r.user.id) ?? []));
    sendScim(res, 200, {
      schemas: [SCIM_LIST_SCHEMA], totalResults: rows.length, startIndex: page.startIndex,
      itemsPerPage: resources.length, Resources: resources,
    });
  }

  @Get('Users/:id')
  async getUser(@Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string): Promise<void> {
    sendScim(res, 200, await this.renderUser(ctxOf(req), id));
  }

  @Post('Users')
  async createUser(@Req() req: ScimRequest, @Res() res: Response): Promise<void> {
    const ctx = ctxOf(req);
    const c = changesFromResource(obj(req.body));
    if (!c.email) throw new ScimError(400, 'userName is required', 'invalidValue');
    if (!EMAIL_RE.test(c.email)) throw new ScimError(400, 'userName must be an email address', 'invalidValue');
    const db = getDb();
    const { defaultRole } = await this.workspaceState(ctx.workspace.id);
    const role: WorkspaceRole = defaultRole === 'admin' || defaultRole === 'viewer' ? defaultRole : 'member';
    // Phase 11 — B1: provisioning needs the plan's SCIM capability and a free seat of the role's type.
    try {
      await assertCapability(ctx.workspace.id, 'scim');
      await assertSeatAvailable(ctx.workspace.id, role, { excludeEmail: c.email });
    } catch (err) {
      if (err instanceof BillingLimitException) throw new ScimError(403, err.message);
      throw err;
    }

    const userId = await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(users).where(eq(sql`lower(${users.email})`, c.email!)).limit(1);
      let user = existing;
      if (existing) {
        const [m] = await tx.select({ role: memberships.role }).from(memberships)
          .where(and(eq(memberships.userId, existing.id), eq(memberships.workspaceId, ctx.workspace.id))).limit(1);
        if (m) throw new ScimError(409, `User ${c.email} already exists`, 'uniqueness');
      } else {
        [user] = await tx.insert(users).values({
          email: c.email!, name: displayNameFrom(c) ?? c.email!.split('@')[0]!, passwordHash: null,
        }).returning();
      }
      await tx.insert(memberships).values({ workspaceId: ctx.workspace.id, userId: user!.id, role });
      await updateScimUserState(ctx.workspace.id, user!.id, () => ({
        externalId: c.externalId ?? null, inactive: c.active === false,
      }), tx);
      return user!.id;
    }).catch((err: unknown) => {
      if ((err as { code?: string }).code === '23505') throw new ScimError(409, `User ${c.email} already exists`, 'uniqueness');
      throw err;
    });

    invalidateScreening();
    if (c.profile && await saveProfileAttrs(ctx.workspace.id, userId, c.profile)) await this.log(ctx, 'user', userId, 'user.profile', { fields: Object.keys(c.profile) }); // Phase 8 — M
    await this.log(ctx, 'user', userId, 'user.create', { active: c.active !== false });
    const resource = await this.renderUser(ctx, userId);
    sendScim(res, 201, resource, resource.meta.location);
  }

  /** Applies attribute changes to a member of this workspace, keeping other workspaces unaffected. */
  private async applyUserChanges(ctx: ScimContext, userId: string, c: UserChanges): Promise<void> {
    const m = await this.userById(ctx, userId);
    const db = getDb();
    const others = await db.select({ workspaceId: memberships.workspaceId }).from(memberships)
      .where(and(eq(memberships.userId, userId), sql`${memberships.workspaceId} <> ${ctx.workspace.id}`));
    const soleWorkspace = others.length === 0;

    if (c.active === false && m.role === 'owner') {
      throw new ScimError(400, 'Workspace owners cannot be deactivated through SCIM', 'mutability');
    }
    const profile: Partial<Pick<UserRow, 'email' | 'name'>> = {};
    if (c.email && c.email !== m.user.email.toLowerCase()) {
      if (!EMAIL_RE.test(c.email)) throw new ScimError(400, 'userName must be an email address', 'invalidValue');
      // The account is shared with other workspaces; only the person (or a sole workspace) may rename it.
      if (!soleWorkspace) throw new ScimError(400, 'userName cannot be changed: this account also belongs to other workspaces', 'mutability');
      const [clash] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, c.email)).limit(1);
      if (clash && clash.id !== userId) throw new ScimError(409, `User ${c.email} already exists`, 'uniqueness');
      profile.email = c.email;
    }
    const name = displayNameFrom(c);
    if (name && name !== m.user.name && soleWorkspace) profile.name = name;

    await db.transaction(async (tx) => {
      if (Object.keys(profile).length) await tx.update(users).set(profile).where(eq(users.id, userId));
      if (c.active !== undefined || c.externalId !== undefined) {
        await updateScimUserState(ctx.workspace.id, userId, (prev) => ({
          externalId: c.externalId !== undefined ? c.externalId : prev?.externalId ?? null,
          inactive: c.active !== undefined ? !c.active : prev?.inactive ?? false,
        }), tx);
      }
    }).catch((err: unknown) => {
      if ((err as { code?: string }).code === '23505') throw new ScimError(409, 'userName is already in use', 'uniqueness');
      throw err;
    });
    invalidateScreening();
    if (c.profile && await saveProfileAttrs(ctx.workspace.id, userId, c.profile)) await this.log(ctx, 'user', userId, 'user.profile', { fields: Object.keys(c.profile) }); // Phase 8 — M
    await this.log(ctx, 'user', userId, 'user.update', {
      ...(c.active !== undefined ? { active: c.active } : {}),
      fields: Object.keys(profile).concat(c.externalId !== undefined ? ['externalId'] : []),
    });
  }

  @Put('Users/:id')
  async replaceUser(@Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string): Promise<void> {
    const ctx = ctxOf(req);
    const body = obj(req.body);
    const c = changesFromResource(body);
    if (!c.email) throw new ScimError(400, 'userName is required', 'invalidValue');
    // PUT replaces: omitted optional attributes are cleared / reset to their defaults.
    if (c.active === undefined) c.active = true;
    if (!('externalId' in body)) c.externalId = null;
    await this.applyUserChanges(ctx, id, c);
    sendScim(res, 200, await this.renderUser(ctx, id));
  }

  @Patch('Users/:id')
  async patchUser(@Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string): Promise<void> {
    const ctx = ctxOf(req);
    const ops = patchOps(req.body);
    const c: UserChanges = {};
    for (const op of ops) {
      if (op.op === 'remove') {
        if (op.path?.toLowerCase() === 'externalid') c.externalId = null;
        else throw new ScimError(400, `Cannot remove ${op.path ?? 'the user'}`, 'mutability');
        continue;
      }
      if (!op.path) changesFromResource(obj(op.value), c);
      else changesFromResource({ [op.path.replace(/^urn:ietf:params:scim:schemas:core:2\.0:User:/i, '')]: op.value }, c);
    }
    await this.applyUserChanges(ctx, id, c);
    sendScim(res, 200, await this.renderUser(ctx, id));
  }

  /** Removes the person from this workspace (membership, this workspace's groups and sessions). */
  @Delete('Users/:id')
  async deleteUser(@Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string): Promise<void> {
    const ctx = ctxOf(req);
    const m = await this.userById(ctx, id);
    if (m.role === 'owner') throw new ScimError(400, 'Workspace owners cannot be removed through SCIM', 'mutability');
    const wsId = ctx.workspace.id;
    await getDb().transaction(async (tx) => {
      await tx.delete(memberships).where(and(eq(memberships.userId, id), eq(memberships.workspaceId, wsId)));
      await tx.delete(sessions).where(and(eq(sessions.userId, id), eq(sessions.workspaceId, wsId)));
      await tx.delete(groupMembers).where(and(
        eq(groupMembers.userId, id),
        inArray(groupMembers.groupId, tx.select({ id: groups.id }).from(groups).where(eq(groups.workspaceId, wsId))),
      ));
      await updateScimUserState(wsId, id, () => null, tx);
      await recomputeUserActive(tx, id);
    });
    invalidateScreening();
    await onWorkspaceGroupsChanged(wsId); // Phase 8 — P: guest links drop people who left the workspace
    await this.log(ctx, 'user', id, 'user.delete');
    sendScim(res, 204);
  }

  // ───────────── Groups ─────────────

  private async groupById(ctx: ScimContext, id: string): Promise<GroupRow> {
    if (!UUID_RE.test(id)) throw new ScimError(404, `Group ${id} not found`);
    const [g] = await getDb().select().from(groups).where(and(eq(groups.id, id), eq(groups.workspaceId, ctx.workspace.id))).limit(1);
    if (!g) throw new ScimError(404, `Group ${id} not found`);
    return g;
  }

  private async groupMembersOf(groupIds: string[]) {
    const map = new Map<string, { value: string; display: string; $ref: string }[]>();
    if (groupIds.length === 0) return map;
    const rows = await getDb().select({ groupId: groupMembers.groupId, userId: users.id, name: users.name }).from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(inArray(groupMembers.groupId, groupIds))
      .orderBy(asc(groupMembers.createdAt));
    for (const r of rows) {
      const list = map.get(r.groupId) ?? [];
      list.push({ value: r.userId, display: r.name, $ref: `${scimBaseUrl()}/Users/${r.userId}` });
      map.set(r.groupId, list);
    }
    return map;
  }

  private groupResource(g: GroupRow, members: { value: string; display: string; $ref: string }[] | null) {
    return {
      schemas: [SCIM_GROUP_SCHEMA],
      id: g.id,
      ...(g.externalId ? { externalId: g.externalId } : {}),
      displayName: g.name,
      ...(members ? { members } : {}),
      meta: { resourceType: 'Group', created: g.createdAt.toISOString(), location: `${scimBaseUrl()}/Groups/${g.id}` },
    };
  }

  private async renderGroup(ctx: ScimContext, id: string, withMembers = true) {
    const g = await this.groupById(ctx, id);
    const m = withMembers ? await this.groupMembersOf([g.id]) : null;
    return this.groupResource(g, m ? m.get(g.id) ?? [] : null);
  }

  /** Member ids must be users of this workspace; anything else is rejected. */
  private async validMemberIds(ctx: ScimContext, value: unknown): Promise<string[]> {
    if (value === undefined || value === null) return [];
    const list = Array.isArray(value) ? value : [value];
    const ids = [...new Set(list.map((v) => obj(v).value).map((v) => (typeof v === 'string' ? v.trim() : '')))];
    if (ids.some((id) => !UUID_RE.test(id))) throw new ScimError(400, 'members[].value must be a user id', 'invalidValue');
    if (ids.length === 0) return [];
    const found = await getDb().select({ userId: memberships.userId }).from(memberships)
      .where(and(eq(memberships.workspaceId, ctx.workspace.id), inArray(memberships.userId, ids)));
    const ok = new Set(found.map((f) => f.userId));
    const missing = ids.filter((id) => !ok.has(id));
    if (missing.length) throw new ScimError(400, `Unknown member(s): ${missing.join(', ')}`, 'invalidValue');
    return ids;
  }

  private async assertUniqueGroupName(ctx: ScimContext, name: string, exceptId?: string) {
    const rows = await getDb().select({ id: groups.id }).from(groups)
      .where(and(eq(groups.workspaceId, ctx.workspace.id), eq(sql`lower(${groups.name})`, name.toLowerCase())));
    if (rows.some((r) => r.id !== exceptId)) throw new ScimError(409, `Group "${name}" already exists`, 'uniqueness');
  }

  @Get('Groups')
  async listGroups(
    @Req() req: ScimRequest, @Res() res: Response,
    @Query('filter') filter?: string, @Query('startIndex') startIndex?: string, @Query('count') count?: string,
    @Query('excludedAttributes') excluded?: string,
  ): Promise<void> {
    const ctx = ctxOf(req);
    const f = parseScimFilter(filter, ['displayName', 'externalId', 'id']);
    const page = paginate(startIndex, count);
    let rows = await getDb().select().from(groups).where(eq(groups.workspaceId, ctx.workspace.id)).orderBy(asc(groups.createdAt), asc(groups.id));
    if (f) {
      rows = rows.filter((g) => {
        if (f.attr === 'displayName') return g.name.toLowerCase() === f.value.toLowerCase();
        if (f.attr === 'id') return g.id === f.value;
        return g.externalId === f.value;
      });
    }
    const pageRows = rows.slice(page.startIndex - 1, page.startIndex - 1 + page.count);
    const withMembers = !(excluded ?? '').split(',').map((s) => s.trim().toLowerCase()).includes('members');
    const members = withMembers ? await this.groupMembersOf(pageRows.map((g) => g.id)) : null;
    const resources = pageRows.map((g) => this.groupResource(g, members ? members.get(g.id) ?? [] : null));
    sendScim(res, 200, {
      schemas: [SCIM_LIST_SCHEMA], totalResults: rows.length, startIndex: page.startIndex,
      itemsPerPage: resources.length, Resources: resources,
    });
  }

  @Get('Groups/:id')
  async getGroup(
    @Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string, @Query('excludedAttributes') excluded?: string,
  ): Promise<void> {
    const withMembers = !(excluded ?? '').split(',').map((s) => s.trim().toLowerCase()).includes('members');
    sendScim(res, 200, await this.renderGroup(ctxOf(req), id, withMembers));
  }

  @Post('Groups')
  async createGroup(@Req() req: ScimRequest, @Res() res: Response): Promise<void> {
    const ctx = ctxOf(req);
    const body = obj(req.body);
    if (typeof body.displayName !== 'string' || !body.displayName.trim()) throw new ScimError(400, 'displayName is required', 'invalidValue');
    const name = str(body.displayName, 'displayName', 200);
    const externalId = body.externalId === undefined || body.externalId === null ? null : str(body.externalId, 'externalId');
    await this.assertUniqueGroupName(ctx, name);
    const memberIds = await this.validMemberIds(ctx, body.members);
    const g = await getDb().transaction(async (tx) => {
      const [row] = await tx.insert(groups).values({
        workspaceId: ctx.workspace.id, name, externalId, metadata: { source: 'scim' },
      }).returning();
      if (memberIds.length) await tx.insert(groupMembers).values(memberIds.map((userId) => ({ groupId: row!.id, userId }))).onConflictDoNothing();
      return row!;
    });
    invalidateScreening();
    await onGroupMembersChanged(ctx.workspace.id, [g.id]); // Phase 8 — P: documents re-check, guest links
    await this.log(ctx, 'group', g.id, 'group.create', { members: memberIds.length });
    const resource = await this.renderGroup(ctx, g.id);
    sendScim(res, 201, resource, resource.meta.location);
  }

  @Put('Groups/:id')
  async replaceGroup(@Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string): Promise<void> {
    const ctx = ctxOf(req);
    const g = await this.groupById(ctx, id);
    const body = obj(req.body);
    if (typeof body.displayName !== 'string' || !body.displayName.trim()) throw new ScimError(400, 'displayName is required', 'invalidValue');
    const name = str(body.displayName, 'displayName', 200);
    await this.assertUniqueGroupName(ctx, name, g.id);
    const externalId = body.externalId === undefined || body.externalId === null ? null : str(body.externalId, 'externalId');
    const memberIds = await this.validMemberIds(ctx, body.members);
    await getDb().transaction(async (tx) => {
      await tx.update(groups).set({ name, externalId }).where(eq(groups.id, g.id));
      await tx.delete(groupMembers).where(eq(groupMembers.groupId, g.id));
      if (memberIds.length) await tx.insert(groupMembers).values(memberIds.map((userId) => ({ groupId: g.id, userId }))).onConflictDoNothing();
    });
    invalidateScreening();
    await onGroupMembersChanged(ctx.workspace.id, [g.id]); // Phase 8 — P
    await this.log(ctx, 'group', g.id, 'group.replace', { members: memberIds.length });
    sendScim(res, 200, await this.renderGroup(ctx, g.id));
  }

  @Patch('Groups/:id')
  async patchGroup(@Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string): Promise<void> {
    const ctx = ctxOf(req);
    const g = await this.groupById(ctx, id);
    const ops = patchOps(req.body);
    let name: string | undefined;
    let externalId: string | null | undefined;
    // Operations apply in order (RFC 7644 §3.5.2) to the current member set.
    const current = (await this.groupMembersOf([g.id])).get(g.id)?.map((m) => m.value) ?? [];
    const members = new Set(current);
    const memberIds = (v: unknown) => {
      const list = v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
      return list.map((x) => obj(x).value).filter((x): x is string => typeof x === 'string').map((x) => x.trim());
    };

    for (const op of ops) {
      const path = op.path ?? '';
      const lower = path.toLowerCase();
      const filtered = /^members\[\s*value\s+eq\s+"([^"]+)"\s*\]$/i.exec(path);
      if (op.op === 'remove') {
        if (filtered) members.delete(filtered[1]!);
        else if (lower === 'members') {
          if (op.value === undefined || op.value === null) members.clear();
          else memberIds(op.value).forEach((id) => members.delete(id));
        } else if (lower === 'externalid') externalId = null;
        else throw new ScimError(400, `Cannot remove ${path || 'the group'}`, 'noTarget');
        continue;
      }
      // add / replace
      const entries: [string, unknown][] = path ? [[path, op.value]] : Object.entries(obj(op.value));
      for (const [k, val] of entries) {
        const key = k.toLowerCase();
        if (key === 'displayname') name = str(val, 'displayName', 200);
        else if (key === 'externalid') externalId = val === null ? null : str(val, 'externalId');
        else if (key === 'members') {
          const ids = await this.validMemberIds(ctx, val);
          if (op.op === 'replace') members.clear();
          ids.forEach((id) => members.add(id));
        } else if (path) throw new ScimError(400, `Unsupported path "${path}"`, 'invalidPath');
      }
    }
    if (name !== undefined) {
      if (!name) throw new ScimError(400, 'displayName cannot be empty', 'invalidValue');
      await this.assertUniqueGroupName(ctx, name, g.id);
    }
    const before = new Set(current);
    const toAdd = [...members].filter((id) => !before.has(id));
    const toRemove = current.filter((id) => !members.has(id));

    await getDb().transaction(async (tx) => {
      const set: Partial<GroupRow> = {};
      if (name !== undefined) set.name = name;
      if (externalId !== undefined) set.externalId = externalId;
      if (Object.keys(set).length) await tx.update(groups).set(set).where(eq(groups.id, g.id));
      if (toAdd.length) await tx.insert(groupMembers).values(toAdd.map((userId) => ({ groupId: g.id, userId }))).onConflictDoNothing();
      if (toRemove.length) await tx.delete(groupMembers).where(and(eq(groupMembers.groupId, g.id), inArray(groupMembers.userId, toRemove)));
    });
    invalidateScreening();
    if (toAdd.length || toRemove.length) await onGroupMembersChanged(ctx.workspace.id, [g.id]); // Phase 8 — P
    await this.log(ctx, 'group', g.id, 'group.update', { added: toAdd.length, removed: toRemove.length });
    // RFC 7644 allows 204 here; returning the resource is friendlier to clients that read it back.
    sendScim(res, 200, await this.renderGroup(ctx, g.id));
  }

  @Delete('Groups/:id')
  async deleteGroup(@Req() req: ScimRequest, @Res() res: Response, @Param('id') id: string): Promise<void> {
    const ctx = ctxOf(req);
    const g = await this.groupById(ctx, id);
    const afterDelete = await beforeGroupDeleted(ctx.workspace.id, g.id); // Phase 8 — P: release provisioned guests
    await getDb().delete(groups).where(and(eq(groups.id, g.id), eq(groups.workspaceId, ctx.workspace.id)));
    invalidateScreening();
    await afterDelete();
    await this.log(ctx, 'group', g.id, 'group.delete', { name: g.name });
    sendScim(res, 204);
  }
}

