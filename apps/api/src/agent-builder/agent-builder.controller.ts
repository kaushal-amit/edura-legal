import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post,
  Query, Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { agentRuns, and, customAgents, customAgentShares, desc, eq, getDb, inArray, memberships, sql, users } from '@edura/db';
import {
  ArchiveCustomAgentSchema, CreateCustomAgentSchema, CustomAgentConfigSchema, ReviewCustomAgentSchema, RunCustomAgentSchema,
  ShareCustomAgentSchema, SuggestCustomAgentSchema, UpdateCustomAgentSchema,
  type CustomAgentConfig, type CustomAgentDTO, type CustomAgentOversightDTO, type CustomAgentRunSummaryDTO, type CustomAgentShareDTO,
  type CustomAgentSuggestionDTO, type CustomAgentSummaryDTO, type CustomAgentVersionDTO, type PlanStep,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, iso, slugify } from '../common/mappers.js';
import { Auth, isAdminRole, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { AgentBuilderService, atLeast, columns, configChanged, type AgentRow } from './agent-builder.service.js';

const RES = (id: string) => ({ type: 'custom_agent', id });

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formulas and quote everything.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

@Controller('agent-builder')
export class AgentBuilderController {
  constructor(
    private readonly svc: AgentBuilderService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private assertCanAuthor(auth: AuthContext): void {
    if (auth.role === 'viewer' || auth.role === 'guest') throw new ForbiddenException('Viewers cannot build agents');
  }

  // ───────────── Agents ─────────────

  /** scope: visible (default) | runnable (the @-mention menu) | all (admins: every agent). */
  @Get('agents')
  async list(@Auth() auth: AuthContext, @Query('scope') scope?: string, @Query('archived') archived?: string): Promise<CustomAgentSummaryDTO[]> {
    const s = scope === 'runnable' || scope === 'all' ? scope : 'visible';
    return this.svc.listFor(auth, { scope: s, archived: archived === '1' || archived === 'true' });
  }

  @Post('agents')
  async create(@Auth() auth: AuthContext, @ZBody(CreateCustomAgentSchema) body: z.infer<typeof CreateCustomAgentSchema>): Promise<CustomAgentDTO> {
    this.assertCanAuthor(auth);
    const { handle: requested, ...rest } = body;
    const config = await this.svc.validateConfig(auth, rest);
    const handle = await this.svc.handleFor(auth.workspace.id, config.name, requested);
    let row: AgentRow;
    try {
      [row] = await getDb().insert(customAgents).values({
        workspaceId: auth.workspace.id, ownerId: auth.user.id, handle, ...columns(config),
        metadata: { lastSavedBy: auth.user.id, lastNote: 'Created' },
      }).returning() as [AgentRow];
    } catch (err) {
      if (/custom_agents_handle_uq/.test((err as Error).message)) throw new ConflictException(`The handle @${handle} is already used in this workspace`);
      throw err;
    }
    await this.audit.log(auth, 'agent_builder.create', RES(row.id), { name: row.name, handle });
    return this.svc.detail(auth, row, { level: 'owner', viaPublication: false });
  }

  @Get('agents/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CustomAgentDTO> {
    const { row, access } = await this.svc.require(auth, id, 'run');
    return this.svc.detail(auth, row, access);
  }

  /** Saves the definition. A save that changes anything becomes a new version (the old one goes to the history). */
  @Patch('agents/:id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateCustomAgentSchema) body: z.infer<typeof UpdateCustomAgentSchema>): Promise<CustomAgentDTO> {
    this.assertCanAuthor(auth);
    const { row, access } = await this.svc.require(auth, id, 'edit');
    const current = ai().customAgentConfig(row);
    const { note, handle: requested, ...patch } = body;
    const merged = CustomAgentConfigSchema.parse({ ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
    const config = await this.svc.validateConfig(auth, merged, current);
    const handle = requested && requested !== row.handle ? await this.svc.handleFor(auth.workspace.id, config.name, requested, row.id) : row.handle;
    if (!configChanged({ ...current, handle: row.handle }, { ...config, handle })) return this.svc.detail(auth, row, access);
    const values = this.svc.nextVersion(row, config, handle, auth.user.id, note ?? null);
    const [updated] = await getDb().update(customAgents).set(values)
      .where(and(eq(customAgents.id, row.id), eq(customAgents.version, row.version))).returning();
    if (!updated) throw new ConflictException('This agent was changed by someone else; reload and try again');
    await this.audit.log(auth, 'agent_builder.update', RES(row.id), { version: updated.version, handle, note: note ?? null });
    return this.svc.detail(auth, updated, access);
  }

  /** Deletes the agent (owner, full access or admin). Runs keep their output; their link to the agent is dropped. */
  @Delete('agents/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { row } = await this.svc.require(auth, id, 'full');
    await getDb().delete(customAgents).where(eq(customAgents.id, row.id));
    await this.audit.log(auth, 'agent_builder.delete', RES(row.id), { name: row.name, handle: row.handle, version: row.version });
  }

  @Post('agents/:id/archive')
  async archive(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ArchiveCustomAgentSchema) body: z.infer<typeof ArchiveCustomAgentSchema>): Promise<CustomAgentDTO> {
    const { row, access } = await this.svc.require(auth, id, 'full');
    const [updated] = await getDb().update(customAgents).set({ archived: body.archived, updatedAt: new Date() }).where(eq(customAgents.id, row.id)).returning();
    await this.audit.log(auth, 'agent_builder.update', RES(row.id), { op: body.archived ? 'archive' : 'unarchive' });
    return this.svc.detail(auth, updated!, access);
  }

  /** A private copy owned by the caller (view access needed). */
  @Post('agents/:id/duplicate')
  async duplicate(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CustomAgentDTO> {
    this.assertCanAuthor(auth);
    const { row } = await this.svc.require(auth, id, 'view');
    const source = ai().customAgentConfig(row);
    const config = await this.svc.validateConfig(auth, {
      ...source, name: `${source.name} (copy)`.slice(0, 120),
      // Keep only knowledge the copier can read.
      knowledge: { ...source.knowledge, ...(await this.svc.readableKnowledge(auth, source.knowledge)),
        playbookIds: await ai().customAgentReadablePlaybookIds(auth.workspace.id, auth.user.id, auth.role, source.knowledge.playbookIds) },
    });
    const handle = await this.svc.handleFor(auth.workspace.id, config.name, undefined);
    const [copy] = await getDb().insert(customAgents).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, handle, ...columns(config),
      metadata: { lastSavedBy: auth.user.id, lastNote: `Copied from ${row.name} v${row.version}` },
    }).returning();
    await this.audit.log(auth, 'agent_builder.create', RES(copy!.id), { op: 'duplicate', sourceId: row.id, sourceVersion: row.version });
    return this.svc.detail(auth, copy!, { level: 'owner', viaPublication: false });
  }

  /** The definition as JSON (view access). Re-import by POSTing it to /agent-builder/agents. */
  @Get('agents/:id/export')
  async export(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const { row } = await this.svc.require(auth, id, 'view');
    const config: CustomAgentConfig & { handle: string } = { ...ai().customAgentConfig(row), handle: row.handle };
    await this.audit.log(auth, 'agent_builder.update', RES(row.id), { op: 'export', version: row.version });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(row.name, 'agent')}-v${row.version}.json`));
    res.end(JSON.stringify({ format: 'edura.custom-agent', version: row.version, agent: config }, null, 2));
  }

  // ───────────── Versions ─────────────

  @Get('agents/:id/versions')
  async versions(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CustomAgentVersionDTO[]> {
    const { row } = await this.svc.require(auth, id, 'view');
    const history = ai().customAgentHistory(row);
    const meta = ai().customAgentMeta(row);
    const names = await this.svc.names([...history.map((h) => h.savedBy ?? ''), meta.lastSavedBy ?? row.ownerId]);
    const rows: CustomAgentVersionDTO[] = history.map((h) => ({
      version: h.version, savedAt: h.savedAt, savedBy: h.savedBy, savedByName: h.savedBy ? names.get(h.savedBy)?.name ?? null : null, note: h.note, current: false,
    }));
    const by = meta.lastSavedBy ?? row.ownerId;
    rows.push({ version: row.version, savedAt: iso(row.updatedAt), savedBy: by, savedByName: names.get(by)?.name ?? null, note: meta.lastNote ?? null, current: true });
    return rows.reverse();
  }

  @Get('agents/:id/versions/:version')
  async version(@Auth() auth: AuthContext, @Param('id') id: string, @Param('version') v: string): Promise<{ version: number; config: CustomAgentConfig }> {
    const { row } = await this.svc.require(auth, id, 'view');
    const n = Number(v);
    const config = Number.isInteger(n) ? ai().customAgentConfigAt(row, n) : null;
    if (!config) throw new NotFoundException('Version not found');
    return { version: n, config };
  }

  /** Restores an earlier version as a new version. */
  @Post('agents/:id/versions/:version/restore')
  async restore(@Auth() auth: AuthContext, @Param('id') id: string, @Param('version') v: string): Promise<CustomAgentDTO> {
    this.assertCanAuthor(auth);
    const { row, access } = await this.svc.require(auth, id, 'edit');
    const n = Number(v);
    const old = Number.isInteger(n) && n !== row.version ? ai().customAgentConfigAt(row, n) : null;
    if (!old) throw new NotFoundException('Version not found');
    const config = await this.svc.validateConfig(auth, old, ai().customAgentConfig(row));
    const values = this.svc.nextVersion(row, config, row.handle, auth.user.id, `Restored version ${n}`);
    const [updated] = await getDb().update(customAgents).set(values)
      .where(and(eq(customAgents.id, row.id), eq(customAgents.version, row.version))).returning();
    if (!updated) throw new ConflictException('This agent was changed by someone else; reload and try again');
    await this.audit.log(auth, 'agent_builder.update', RES(row.id), { op: 'restore', from: n, version: updated.version });
    return this.svc.detail(auth, updated, access);
  }

  // ───────────── Sharing ─────────────

  @Get('agents/:id/shares')
  async shares(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CustomAgentShareDTO[]> {
    await this.svc.require(auth, id, 'view');
    const rows = await getDb().select({ userId: customAgentShares.userId, level: customAgentShares.level, createdAt: customAgentShares.createdAt, email: users.email, name: users.name })
      .from(customAgentShares).innerJoin(users, eq(users.id, customAgentShares.userId))
      .where(eq(customAgentShares.agentId, id)).orderBy(users.name);
    return rows.map((r) => ({ userId: r.userId, email: r.email, name: r.name, level: r.level, createdAt: iso(r.createdAt) }));
  }

  @Post('agents/:id/shares')
  async share(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ShareCustomAgentSchema) body: z.infer<typeof ShareCustomAgentSchema>): Promise<CustomAgentShareDTO[]> {
    const { row } = await this.svc.require(auth, id, 'full');
    if (auth.workspace.settings?.sharingEnabled === false) throw new ForbiddenException('Sharing is turned off for this workspace');
    const db = getDb();
    const [target] = await db.select({ id: users.id, name: users.name, role: memberships.role }).from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, auth.workspace.id)))
      .where(sql`lower(${users.email}) = ${body.email.toLowerCase()}`).limit(1);
    if (!target) throw new NotFoundException('No member of this workspace has that email');
    if (target.role === 'guest') throw new BadRequestException('Agents cannot be shared with guests');
    if (target.id === row.ownerId) throw new BadRequestException('The owner already has full access');
    await db.insert(customAgentShares).values({ agentId: row.id, userId: target.id, level: body.level, grantedBy: auth.user.id })
      .onConflictDoUpdate({ target: [customAgentShares.agentId, customAgentShares.userId], set: { level: body.level, grantedBy: auth.user.id } });
    if (row.visibility === 'private') await db.update(customAgents).set({ visibility: 'shared' }).where(eq(customAgents.id, row.id));
    await this.audit.log(auth, 'agent_builder.share', RES(row.id), { userId: target.id, level: body.level });
    await this.svc.notifyUsers(auth, [target.id], 'agent_builder.shared', `${auth.user.name} shared the agent "${row.name}" with you`,
      `Access: ${body.level}. Mention it in Assist with @${row.handle}.`, `/agents/builder/${row.id}`);
    return this.shares(auth, id);
  }

  @Delete('agents/:id/shares/:userId')
  @HttpCode(204)
  async unshare(@Auth() auth: AuthContext, @Param('id') id: string, @Param('userId') userId: string): Promise<void> {
    const { row } = await this.svc.require(auth, id, 'full');
    assertUuid(userId, 'User');
    const db = getDb();
    await db.delete(customAgentShares).where(and(eq(customAgentShares.agentId, row.id), eq(customAgentShares.userId, userId)));
    const [left] = await db.select({ n: sql<number>`count(*)::int` }).from(customAgentShares).where(eq(customAgentShares.agentId, row.id));
    if (row.visibility === 'shared' && !Number(left?.n ?? 0)) await db.update(customAgents).set({ visibility: 'private' }).where(eq(customAgents.id, row.id));
    await this.audit.log(auth, 'agent_builder.share', RES(row.id), { op: 'revoke', userId });
  }

  // ───────────── Publishing (workspace-wide, needs admin approval) ─────────────

  @Post('agents/:id/publish')
  async publish(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CustomAgentDTO> {
    const { row, access } = await this.svc.require(auth, id, 'full');
    if (row.archived) throw new ConflictException('Unarchive the agent before publishing it');
    const meta = ai().customAgentMeta(row);
    if (row.visibility === 'published' && meta.approvedVersion === row.version) throw new ConflictException('This version is already published');
    if (row.publishStatus === 'pending' && !isAdminRole(auth.role)) throw new ConflictException('A publish request is already waiting for approval');
    const before = row.visibility === 'published' ? meta.visibilityBeforePublish ?? 'shared' : row.visibility;
    const now = new Date().toISOString();
    const admin = isAdminRole(auth.role);
    const [updated] = await getDb().update(customAgents).set(admin
      ? {
          visibility: 'published', publishStatus: 'approved', updatedAt: new Date(),
          metadata: { ...meta, visibilityBeforePublish: before, approvedVersion: row.version, requestedAt: now, requestedBy: auth.user.id, reviewedBy: auth.user.id, reviewNote: 'Published by an admin' },
        }
      : {
          publishStatus: 'pending', updatedAt: new Date(),
          metadata: { ...meta, visibilityBeforePublish: before, requestedAt: now, requestedBy: auth.user.id, reviewNote: null },
        }).where(eq(customAgents.id, row.id)).returning();
    await this.audit.log(auth, 'agent_builder.publish', RES(row.id), { version: row.version, autoApproved: admin });
    if (!admin) {
      await this.svc.notifyUsers(auth, await this.svc.adminIds(auth.workspace.id), 'agent_builder.publish_requested',
        `${auth.user.name} asked to publish the agent "${row.name}"`, `Version ${row.version}. Review it in Settings → Agent approvals.`, '/settings?tab=agent-approvals');
    }
    return this.svc.detail(auth, updated!, access);
  }

  /** Withdraws a publish request or unpublishes (owner / full access, or an admin). */
  @Post('agents/:id/unpublish')
  async unpublish(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CustomAgentDTO> {
    const { row, access } = await this.svc.require(auth, id, 'full');
    const meta = ai().customAgentMeta(row);
    const [n] = await getDb().select({ n: sql<number>`count(*)::int` }).from(customAgentShares).where(eq(customAgentShares.agentId, row.id));
    const [updated] = await getDb().update(customAgents).set({
      visibility: Number(n?.n ?? 0) ? 'shared' : 'private', publishStatus: 'draft', updatedAt: new Date(),
      metadata: { ...meta, approvedVersion: null, requestedAt: null, requestedBy: null },
    }).where(eq(customAgents.id, row.id)).returning();
    await this.audit.log(auth, 'agent_builder.publish', RES(row.id), { op: 'unpublish', previous: row.visibility, previousStatus: row.publishStatus });
    return this.svc.detail(auth, updated!, access);
  }

  // ───────────── Runs ─────────────

  /** Starts a run of the agent (awaiting plan approval, like every agent run). */
  @Post('agents/:id/run')
  async run(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(RunCustomAgentSchema) body: z.infer<typeof RunCustomAgentSchema>): Promise<{ runId: string; steps: PlanStep[]; version: number }> {
    if (!ai().customAgentRoleMayRun(auth.role)) throw new ForbiddenException('Your role cannot run agents');
    const { row, access } = await this.svc.require(auth, id, 'run');
    if (row.archived) throw new ConflictException('This agent is archived');
    if (body.test && !atLeast(access.level, 'edit')) throw new ForbiddenException('Only editors can test-run the latest version');
    await this.access.assertContext(auth, body.context);
    if (body.threadId) await this.access.thread(auth, body.threadId, 'edit');
    const version = body.test ? row.version : ai().customAgentVersionToRun(row, access);
    const fields = (ai().customAgentConfigAt(row, version) ?? ai().customAgentConfig(row)).inputs;
    const { inputs, errors } = ai().normaliseCustomAgentInputs(fields, body.inputs);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const created = await ai().createCustomAgentRun({
      workspaceId: auth.workspace.id, userId: auth.user.id, row, access, task: body.task, inputs,
      context: body.context, threadId: body.threadId ?? null, test: body.test,
    });
    await this.audit.log(auth, 'agent_builder.run', RES(row.id), {
      runId: created.runId, version: created.version, via: body.test ? 'test' : 'builder', droppedKnowledge: created.droppedKnowledge,
    });
    return { runId: created.runId, steps: created.steps, version: created.version };
  }

  /** Runs of this agent. Editors see everyone's runs (task text only for their own); runners see their own. */
  @Get('agents/:id/runs')
  async runs(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CustomAgentRunSummaryDTO[]> {
    const { row, access } = await this.svc.require(auth, id, 'run');
    const all = atLeast(access.level, 'edit');
    const conds = [eq(agentRuns.workspaceId, auth.workspace.id), sql`${agentRuns.context}->>'customAgentId' = ${row.id}`,
      sql`${agentRuns.context}->>'simulationRunId' is null`]; // Phase 11 — B5: simulation runs are listed on the Test tab
    if (!all) conds.push(eq(agentRuns.userId, auth.user.id));
    const rows = await getDb().select().from(agentRuns).where(and(...conds)).orderBy(desc(agentRuns.createdAt)).limit(100);
    const names = await this.svc.names(rows.map((r) => r.userId));
    return rows.map((r) => {
      const link = (r.context ?? {}) as { customAgentVersion?: number };
      const mine = r.userId === auth.user.id || isAdminRole(auth.role);
      return {
        id: r.id, task: mine ? r.task : '', status: r.status, version: typeof link.customAgentVersion === 'number' ? link.customAgentVersion : null,
        userId: r.userId, userName: names.get(r.userId)?.name ?? 'Unknown', threadId: mine ? r.threadId : null,
        createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
      };
    });
  }

  /** Suggested agent for an Assist prompt (fast-tier classification over the agents the caller can run). */
  @Post('suggest')
  @HttpCode(200)
  async suggest(@Auth() auth: AuthContext, @ZBody(SuggestCustomAgentSchema) body: z.infer<typeof SuggestCustomAgentSchema>): Promise<CustomAgentSuggestionDTO> {
    if (ai().customAgentMentionedHandle(body.prompt)) return { agent: null, reason: null };
    const runnable = await ai().runnableCustomAgents(auth.workspace.id, auth.user.id, auth.role);
    if (!runnable.length) return { agent: null, reason: null };
    const candidates = runnable.map(({ row }) => ({ id: row.id, name: row.name, handle: row.handle, description: row.description }));
    const r = await ai().suggestCustomAgent({
      prompt: body.prompt, candidates, allowed: auth.workspace.settings?.allowedModelTiers,
      usage: { workspaceId: auth.workspace.id, userId: auth.user.id },
    });
    if (!r.candidate) return { agent: null, reason: null };
    const { id, name, handle, description } = r.candidate;
    return { agent: { id, name, handle, description }, reason: r.reason };
  }

  // ───────────── Settings → Agent approvals (admins) ─────────────

  @Get('approvals')
  @Roles('owner', 'admin')
  async approvals(@Auth() auth: AuthContext): Promise<CustomAgentOversightDTO[]> {
    return this.oversight(auth);
  }

  @Post('approvals/:id')
  @Roles('owner', 'admin')
  async review(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ReviewCustomAgentSchema) body: z.infer<typeof ReviewCustomAgentSchema>): Promise<CustomAgentOversightDTO> {
    const row = await this.svc.load(auth, id);
    if (row.publishStatus !== 'pending') throw new ConflictException('This agent has no pending publish request');
    const meta = ai().customAgentMeta(row);
    const approve = body.decision === 'approve';
    await getDb().update(customAgents).set(approve
      ? { visibility: 'published', publishStatus: 'approved', updatedAt: new Date(), metadata: { ...meta, approvedVersion: row.version, reviewedBy: auth.user.id, reviewNote: body.note ?? null } }
      : { publishStatus: 'rejected', updatedAt: new Date(), metadata: { ...meta, reviewedBy: auth.user.id, reviewNote: body.note ?? null } })
      .where(eq(customAgents.id, row.id));
    await this.audit.log(auth, 'agent_builder.approve', RES(row.id), { decision: body.decision, version: row.version, note: body.note ?? null });
    const notifyIds = [...new Set([row.ownerId, meta.requestedBy ?? row.ownerId])];
    await this.svc.notifyUsers(auth, notifyIds, approve ? 'agent_builder.approved' : 'agent_builder.rejected',
      approve ? `"${row.name}" is published to the workspace` : `Publishing "${row.name}" was not approved`,
      body.note ?? (approve ? `Version ${row.version} is now available to every member.` : 'You can change the agent and ask again.'), `/agents/builder/${row.id}`);
    const [out] = await this.oversight(auth, [row.id]);
    return out!;
  }

  @Get('approvals/export.csv')
  @Roles('owner', 'admin')
  async exportCsv(@Auth() auth: AuthContext, @Res() res: Response): Promise<void> {
    const rows = await this.oversight(auth);
    const header = ['Name', 'Handle', 'Owner', 'Owner email', 'Visibility', 'Publish status', 'Version', 'Approved version', 'Archived', 'Shares', 'Runs', 'Last run', 'Requested', 'Updated'];
    const lines = [header.map(csvCell).join(',')].concat(rows.map((r) => [
      r.name, r.handle, r.ownerName, r.ownerEmail, r.visibility, r.publishStatus, r.version, r.approvedVersion ?? '', r.archived ? 'yes' : 'no',
      r.shares, r.runs, r.lastRunAt ?? '', r.requestedAt ?? '', r.updatedAt,
    ].map(csvCell).join(',')));
    await this.audit.log(auth, 'agent_builder.approve', null, { op: 'export_csv', agents: rows.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(`agent-oversight-${new Date().toISOString().slice(0, 10)}.csv`));
    res.end(`${lines.join('\r\n')}\r\n`);
  }

  private async oversight(auth: AuthContext, only?: string[]): Promise<CustomAgentOversightDTO[]> {
    const db = getDb();
    const conds = [eq(customAgents.workspaceId, auth.workspace.id)];
    if (only?.length) conds.push(inArray(customAgents.id, only));
    const rows = await db.select().from(customAgents).where(and(...conds)).orderBy(desc(customAgents.updatedAt)).limit(1000);
    const ids = rows.map((r) => r.id);
    const stats = await this.svc.runStats(ids);
    const shareCounts = ids.length
      ? await db.select({ agentId: customAgentShares.agentId, n: sql<number>`count(*)::int` }).from(customAgentShares).where(inArray(customAgentShares.agentId, ids)).groupBy(customAgentShares.agentId)
      : [];
    const sharesOf = new Map(shareCounts.map((s) => [s.agentId, Number(s.n)]));
    const names = await this.svc.names(rows.map((r) => r.ownerId));
    const out = rows.map((r) => {
      const meta = ai().customAgentMeta(r);
      const s = stats.get(r.id);
      return {
        id: r.id, name: r.name, handle: r.handle, ownerId: r.ownerId, ownerName: names.get(r.ownerId)?.name ?? 'Unknown', ownerEmail: names.get(r.ownerId)?.email ?? '',
        visibility: r.visibility, publishStatus: r.publishStatus, version: r.version,
        approvedVersion: typeof meta.approvedVersion === 'number' ? meta.approvedVersion : null, archived: r.archived,
        shares: sharesOf.get(r.id) ?? 0, runs: s?.runs ?? 0, lastRunAt: s?.lastRunAt ?? null,
        requestedAt: meta.requestedAt ?? null, updatedAt: iso(r.updatedAt),
      } satisfies CustomAgentOversightDTO;
    });
    // Pending requests first, then by last update.
    return out.sort((a, b) => Number(b.publishStatus === 'pending') - Number(a.publishStatus === 'pending'));
  }
}
