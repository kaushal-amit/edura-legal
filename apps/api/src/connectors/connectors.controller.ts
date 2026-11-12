import {
  BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put,
} from '@nestjs/common';
import type { z } from 'zod';
import { and, asc, connectors, eq, getDb, groups, inArray, memberships, notifications } from '@edura/db';
import {
  ApproveConnectorToolsSchema, ConnectorGroupsSchema, // Phase 8 — S
  CreateConnectorSchema, UpdateConnectorSchema, connectorExposedToolName,
  type ConnectorAvailableDTO, type ConnectorDTO, type ConnectorTestResultDTO,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type ConnectorRow = typeof connectors.$inferSelect;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function iso(d: Date | null | undefined): string | null {
  return d ? new Date(d).toISOString() : null;
}

export function toConnectorDTO(r: ConnectorRow, slug: string): ConnectorDTO {
  const allowed = new Set(r.allowedTools ?? []);
  const confirm = new Set(r.confirmTools ?? []);
  const meta = (r.metadata ?? {}) as { lastTestedAt?: string };
  // Phase 8 — S: description pinning.
  const blocked = new Set<string>(ai().blockedConnectorTools(r));
  const pins = r.approvedToolHashes ?? {};
  return {
    id: r.id, name: r.name, slug, url: r.url, enabled: r.enabled,
    hasAuth: Boolean(r.authEncrypted && r.authEncrypted.length),
    allowedTools: [...allowed], confirmTools: [...confirm].filter((t) => allowed.has(t)),
    tools: (r.toolsCache ?? []).map((t) => ({
      name: t.name, description: ai().sanitizeConnectorText(t.description ?? ''), inputSchema: t.inputSchema ?? null,
      allowed: allowed.has(t.name), requiresConfirmation: allowed.has(t.name) && confirm.has(t.name),
      exposedName: connectorExposedToolName(slug, t.name),
      approved: allowed.has(t.name) && !!pins[t.name] && !blocked.has(t.name), blocked: blocked.has(t.name),
    })),
    groupIds: r.groupIds ?? [], blockedTools: [...blocked],
    lastError: r.lastError, lastTestedAt: meta.lastTestedAt ?? null,
    createdAt: iso(r.createdAt)!, updatedAt: iso(r.updatedAt)!,
  };
}

/** Never let a URL be stored that the SSRF guard would refuse. 400 with the reason. */
async function assertSafeUrl(url: string): Promise<void> {
  try {
    await ai().assertSafeConnectorUrl(url);
  } catch (err) {
    if (err instanceof Error && err.name === 'ConnectorUrlError') throw new BadRequestException(err.message);
    throw err;
  }
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return ''; }
}

@Controller('connectors')
export class ConnectorsController {
  constructor(private readonly audit: AuditService) {}

  private async rows(workspaceId: string): Promise<ConnectorRow[]> {
    return getDb().select().from(connectors).where(eq(connectors.workspaceId, workspaceId)).orderBy(asc(connectors.createdAt));
  }

  private async load(auth: AuthContext, id: string): Promise<{ row: ConnectorRow; slug: string }> {
    if (!UUID_RE.test(id)) throw new NotFoundException('Connector not found');
    const all = await this.rows(auth.workspace.id);
    const row = all.find((r) => r.id === id);
    if (!row) throw new NotFoundException('Connector not found');
    return { row, slug: ai().connectorSlugs(all).get(row.id)! };
  }

  private async dto(auth: AuthContext, id: string): Promise<ConnectorDTO> {
    const { row, slug } = await this.load(auth, id);
    return toConnectorDTO(row, slug);
  }

  /** Any member: enabled connectors and their allowed tools (no URLs, no secrets). */
  @Get('available')
  async available(@Auth() auth: AuthContext): Promise<ConnectorAvailableDTO[]> {
    const all = await this.rows(auth.workspace.id);
    // Phase 8 — S: only connectors the caller's groups may use.
    const usable: Set<string> = await ai().connectorGroupFilter(all, auth.user.id);
    const bindings = ai().connectorBindingsFor(all.filter((r) => usable.has(r.id)), all);
    const byConnector = new Map<string, ConnectorAvailableDTO>();
    for (const b of bindings) {
      let c = byConnector.get(b.connectorId);
      if (!c) { c = { id: b.connectorId, name: b.connectorName, slug: b.slug, tools: [] }; byConnector.set(b.connectorId, c); }
      c.tools.push({ name: b.tool, exposedName: b.exposedName, description: b.description, requiresConfirmation: b.requiresConfirmation });
    }
    return [...byConnector.values()];
  }

  @Get()
  @Roles('owner', 'admin')
  async list(@Auth() auth: AuthContext): Promise<ConnectorDTO[]> {
    const all = await this.rows(auth.workspace.id);
    const slugs = ai().connectorSlugs(all);
    return all.map((r) => toConnectorDTO(r, slugs.get(r.id)!));
  }

  @Post()
  @Roles('owner', 'admin')
  async create(@Auth() auth: AuthContext, @ZBody(CreateConnectorSchema) body: z.infer<typeof CreateConnectorSchema>): Promise<ConnectorDTO> {
    await assertSafeUrl(body.url);
    const authEncrypted = body.authorization ? await ai().encryptConnectorAuth(auth.workspace.id, body.authorization) : null;
    const [row] = await getDb().insert(connectors).values({
      workspaceId: auth.workspace.id, name: body.name, url: body.url, authEncrypted, enabled: body.enabled,
      allowedTools: [], confirmTools: [], toolsCache: [], createdBy: auth.user.id,
    }).returning({ id: connectors.id });
    await this.audit.log(auth, 'connector.create', { type: 'connector', id: row!.id }, { name: body.name, host: hostOf(body.url), hasAuth: Boolean(authEncrypted) });
    return this.dto(auth, row!.id);
  }

  @Patch(':id')
  @Roles('owner', 'admin')
  async update(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateConnectorSchema) body: z.infer<typeof UpdateConnectorSchema>,
  ): Promise<ConnectorDTO> {
    const { row } = await this.load(auth, id);
    const patch: Partial<typeof connectors.$inferInsert> = { updatedAt: new Date() };
    let toolsCache = row.toolsCache ?? [];
    let allowed = body.allowedTools ?? row.allowedTools ?? [];
    let confirm = body.confirmTools ?? row.confirmTools ?? [];
    if (body.name !== undefined) patch.name = body.name;
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (body.url !== undefined && body.url !== row.url) {
      await assertSafeUrl(body.url);
      patch.url = body.url;
      // A different server: forget its tools until the admin tests it again.
      toolsCache = [];
      allowed = [];
      confirm = [];
      patch.toolsCache = [];
      patch.lastError = null;
      patch.metadata = { ...(row.metadata ?? {}), lastTestedAt: null };
    }
    if (body.authorization !== undefined) {
      patch.authEncrypted = body.authorization === null ? null : await ai().encryptConnectorAuth(auth.workspace.id, body.authorization);
    }
    const known = new Set(toolsCache.map((t) => t.name));
    const unknown = (body.allowedTools ?? []).filter((t) => !known.has(t));
    if (unknown.length) throw new BadRequestException(`Unknown tool(s): ${unknown.slice(0, 5).join(', ')}. Test the connection first.`);
    allowed = [...new Set(allowed)].filter((t) => known.has(t));
    confirm = [...new Set(confirm)].filter((t) => allowed.includes(t));
    patch.allowedTools = allowed;
    patch.confirmTools = confirm;
    // Phase 8 — S: newly allowed tools are pinned at their current description; tools still allowed keep their pin
    // (a blocked tool is re-approved only through POST :id/approve); disallowed tools lose it.
    const prior = patch.url ? {} : (row.approvedToolHashes ?? {});
    const kept = Object.fromEntries(Object.entries(prior).filter(([t]) => allowed.includes(t)));
    patch.approvedToolHashes = ai().pinConnectorTools(toolsCache, allowed.filter((t) => !kept[t]), kept);
    await getDb().update(connectors).set(patch).where(and(eq(connectors.id, id), eq(connectors.workspaceId, auth.workspace.id)));
    await this.audit.log(auth, 'connector.update', { type: 'connector', id }, {
      fields: Object.keys(body).filter((k) => (body as Record<string, unknown>)[k] !== undefined),
      allowedTools: allowed, confirmTools: confirm, enabled: patch.enabled ?? row.enabled,
    });
    return this.dto(auth, id);
  }

  @Delete(':id')
  @Roles('owner', 'admin')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { row } = await this.load(auth, id);
    await getDb().delete(connectors).where(and(eq(connectors.id, id), eq(connectors.workspaceId, auth.workspace.id)));
    await this.audit.log(auth, 'connector.delete', { type: 'connector', id }, { name: row.name, host: hostOf(row.url) });
  }

  /** Connect with the MCP SDK, run tools/list, and cache the result. */
  @Post(':id/test')
  @Roles('owner', 'admin')
  @HttpCode(200)
  async test(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ConnectorTestResultDTO> {
    const { row } = await this.load(auth, id);
    const t0 = Date.now();
    const lastTestedAt = new Date().toISOString();
    let authValue: string | null = null;
    let ok = false;
    let error: string | null = null;
    try {
      authValue = await ai().decryptConnectorAuth(auth.workspace.id, row.authEncrypted);
      const tools = await ai().listConnectorMcpTools({ url: row.url, authorization: authValue });
      const known = new Set(tools.map((t) => t.name));
      const allowed = (row.allowedTools ?? []).filter((t) => known.has(t));
      // Phase 8 — S: compare each allowed tool's description with its pin; changed tools are blocked until re-approved.
      const wasBlocked = new Set<string>(ai().blockedConnectorTools(row));
      const { changed, pins } = ai().diffConnectorToolPins(allowed, tools, row.approvedToolHashes ?? {}) as { changed: string[]; pins: Record<string, string> };
      await getDb().update(connectors).set({
        toolsCache: tools, lastError: null, allowedTools: allowed, confirmTools: (row.confirmTools ?? []).filter((t) => allowed.includes(t)),
        approvedToolHashes: pins,
        metadata: { ...(row.metadata ?? {}), lastTestedAt }, updatedAt: new Date(),
      }).where(eq(connectors.id, id));
      const fresh = changed.filter((t) => !wasBlocked.has(t));
      if (fresh.length) await this.alertChanged(auth, row, fresh);
      ok = true;
    } catch (err) {
      error = err instanceof Error && err.name === 'ConnectorUrlError' ? err.message : ai().connectorErrorMessage(err, authValue);
      await getDb().update(connectors).set({ lastError: error, metadata: { ...(row.metadata ?? {}), lastTestedAt }, updatedAt: new Date() }).where(eq(connectors.id, id));
    }
    const connector = await this.dto(auth, id);
    await this.audit.log(auth, 'connector.update', { type: 'connector', id }, { op: 'test', ok, tools: connector.tools.length });
    return { ok, error, durationMs: Date.now() - t0, connector };
  }

  // ───────────── Phase 8 — S: governance ─────────────

  /** Changed tool descriptions: audit event and an in-app alert to every owner and admin. */
  private async alertChanged(auth: AuthContext, row: ConnectorRow, tools: string[]): Promise<void> {
    await this.audit.log(auth, 'connector.tool_changed', { type: 'connector', id: row.id }, { connector: row.name, tools });
    const admins = await getDb().select({ userId: memberships.userId }).from(memberships)
      .where(and(eq(memberships.workspaceId, auth.workspace.id), inArray(memberships.role, ['owner', 'admin'])));
    if (!admins.length) return;
    await getDb().insert(notifications).values(admins.map((a) => ({
      workspaceId: auth.workspace.id, userId: a.userId, kind: 'connector.tool_changed',
      title: `${row.name}: ${tools.length === 1 ? `the tool "${tools[0]}" changed` : `${tools.length} tools changed`}`,
      body: 'The connector server changed how these tools describe themselves. They are blocked until an admin reviews and re-approves them.',
      link: '/settings?tab=connectors',
    }))).catch(() => undefined);
  }

  /** Re-approve tools (after reviewing a changed description): pins them at the current description and unblocks them. */
  @Post(':id/approve')
  @Roles('owner', 'admin')
  @HttpCode(200)
  async approve(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ApproveConnectorToolsSchema) body: z.infer<typeof ApproveConnectorToolsSchema>): Promise<ConnectorDTO> {
    const { row } = await this.load(auth, id);
    const allowed = new Set(row.allowedTools ?? []);
    const bad = body.tools.filter((t) => !allowed.has(t));
    if (bad.length) throw new BadRequestException(`Allow these tools first: ${bad.slice(0, 5).join(', ')}`);
    const pins = ai().pinConnectorTools(row.toolsCache ?? [], body.tools, row.approvedToolHashes ?? {});
    await getDb().update(connectors).set({ approvedToolHashes: pins, updatedAt: new Date() })
      .where(and(eq(connectors.id, id), eq(connectors.workspaceId, auth.workspace.id)));
    await this.audit.log(auth, 'connector.tool_approve', { type: 'connector', id }, { connector: row.name, tools: body.tools });
    return this.dto(auth, id);
  }

  /** Per-group enablement: only members of these groups may use the connector (empty = everyone). */
  @Put(':id/groups')
  @Roles('owner', 'admin')
  async setGroups(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ConnectorGroupsSchema) body: z.infer<typeof ConnectorGroupsSchema>): Promise<ConnectorDTO> {
    const { row } = await this.load(auth, id);
    const ids = [...new Set(body.groupIds)];
    if (ids.length) {
      const found = await getDb().select({ id: groups.id }).from(groups).where(and(eq(groups.workspaceId, auth.workspace.id), inArray(groups.id, ids)));
      if (found.length !== ids.length) throw new BadRequestException('Unknown group');
    }
    await getDb().update(connectors).set({ groupIds: ids, updatedAt: new Date() })
      .where(and(eq(connectors.id, id), eq(connectors.workspaceId, auth.workspace.id)));
    await this.audit.log(auth, 'connector.groups_update', { type: 'connector', id }, { connector: row.name, groupIds: ids });
    return this.dto(auth, id);
  }
}
