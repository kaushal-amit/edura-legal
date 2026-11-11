import { BadRequestException, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, clientMatterAcks, clientMatters, clientMatterTags, count, eq, getDb, governanceSettings, messages, sql, workspaces,
} from '@edura/db';
import {
  ClientMatterImportSchema, ClientMatterInputSchema, RetentionSettingsSchema, TagClientMatterSchema, UpdateGovernanceSchema,
  type ClientMatterDTO, type ClientMatterGateDTO, type ClientMatterImportResultDTO, type GovernanceSettingsDTO, type RetentionPreviewDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { parseCsv, toClientMatterDTO } from './controls.js';
import { loadGovernance, resolveGate } from './gate.js';

const toGovDto = (g: Awaited<ReturnType<typeof loadGovernance>>): GovernanceSettingsDTO => ({
  requireClientMatter: g.requireClientMatter, requireAck: g.requireAck, policyText: g.policyText, policyVersion: g.policyVersion,
});

/** Phase 7 — C5/C6: retention preview and client-matter numbers (list, CSV import, tags, first-query gate, policy acknowledgement). */
@Controller('governance')
export class GovernanceController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  // ───────────────────────── C5: retention ─────────────────────────

  @Get('retention')
  @Roles('owner', 'admin')
  async retention(@Auth() auth: AuthContext): Promise<RetentionPreviewDTO> {
    return retrieval().retentionPreview(auth.workspace.id);
  }

  @Put('retention')
  @Roles('owner', 'admin')
  async setRetention(@Auth() auth: AuthContext, @ZBody(RetentionSettingsSchema) body: z.infer<typeof RetentionSettingsSchema>): Promise<RetentionPreviewDTO> {
    const db = getDb();
    await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ retentionDays: body.assistRetentionDays })}::jsonb` })
      .where(eq(workspaces.id, auth.workspace.id));
    await db.insert(governanceSettings).values({ workspaceId: auth.workspace.id, recycleDays: body.recycleDays })
      .onConflictDoUpdate({ target: governanceSettings.workspaceId, set: { recycleDays: body.recycleDays, updatedAt: new Date() } });
    await this.audit.log(auth, 'retention.update', { type: 'workspace', id: auth.workspace.id }, { ...body });
    return retrieval().retentionPreview(auth.workspace.id);
  }

  // ───────────────────────── C6: governance settings ─────────────────────────

  @Get('settings')
  async settings(@Auth() auth: AuthContext): Promise<GovernanceSettingsDTO> {
    return toGovDto(await loadGovernance(auth.workspace.id));
  }

  @Put('settings')
  @Roles('owner', 'admin')
  async updateSettings(@Auth() auth: AuthContext, @ZBody(UpdateGovernanceSchema) body: z.infer<typeof UpdateGovernanceSchema>): Promise<GovernanceSettingsDTO> {
    const cur = await loadGovernance(auth.workspace.id);
    const policyChanged = body.policyText !== undefined && body.policyText !== cur.policyText;
    const next = {
      workspaceId: auth.workspace.id,
      requireClientMatter: body.requireClientMatter ?? cur.requireClientMatter,
      requireAck: body.requireAck ?? cur.requireAck,
      policyText: body.policyText ?? cur.policyText,
      // A changed policy asks everyone to acknowledge again.
      policyVersion: policyChanged ? cur.policyVersion + 1 : cur.policyVersion,
      recycleDays: cur.recycleDays,
      updatedAt: new Date(),
    };
    await getDb().insert(governanceSettings).values(next).onConflictDoUpdate({ target: governanceSettings.workspaceId, set: next });
    await this.audit.log(auth, 'governance.update', { type: 'workspace', id: auth.workspace.id }, { ...body, policyText: body.policyText === undefined ? undefined : '(updated)' });
    return toGovDto(await loadGovernance(auth.workspace.id));
  }

  // ───────────────────────── C6: client-matter numbers ─────────────────────────

  /** Active client-matters for pickers; admins can pass `all=1` to include inactive ones. */
  @Get('client-matters')
  async list(@Auth() auth: AuthContext, @Query('all') all?: string, @Query('q') q?: string): Promise<ClientMatterDTO[]> {
    const rows = await getDb().select().from(clientMatters).where(eq(clientMatters.workspaceId, auth.workspace.id))
      .orderBy(asc(clientMatters.clientNumber), asc(clientMatters.matterNumber)).limit(20_000);
    const showAll = all === '1' && (auth.role === 'owner' || auth.role === 'admin');
    const needle = (q ?? '').trim().toLowerCase();
    return rows
      .filter((r) => showAll || r.active)
      .filter((r) => !needle || `${r.clientNumber} ${r.matterNumber} ${r.clientName} ${r.matterName}`.toLowerCase().includes(needle))
      .map(toClientMatterDTO);
  }

  @Post('client-matters')
  @Roles('owner', 'admin')
  async create(@Auth() auth: AuthContext, @ZBody(ClientMatterInputSchema) body: z.infer<typeof ClientMatterInputSchema>): Promise<ClientMatterDTO> {
    const [dup] = await getDb().select({ id: clientMatters.id }).from(clientMatters).where(and(
      eq(clientMatters.workspaceId, auth.workspace.id), eq(clientMatters.clientNumber, body.clientNumber), eq(clientMatters.matterNumber, body.matterNumber))).limit(1);
    if (dup) throw new ConflictException('That client and matter number already exists');
    const [row] = await getDb().insert(clientMatters).values({
      workspaceId: auth.workspace.id, clientNumber: body.clientNumber, matterNumber: body.matterNumber,
      clientName: body.clientName ?? '', matterName: body.matterName ?? '', policyText: body.policyText ?? null, active: body.active ?? true,
    }).returning();
    await this.audit.log(auth, 'client_matter.update', { type: 'client_matter', id: row!.id }, { op: 'create', clientNumber: body.clientNumber, matterNumber: body.matterNumber });
    return toClientMatterDTO(row!);
  }

  @Put('client-matters/:id')
  @Roles('owner', 'admin')
  async update(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(ClientMatterInputSchema.partial()) body: Partial<z.infer<typeof ClientMatterInputSchema>>,
  ): Promise<ClientMatterDTO> {
    assertUuid(id, 'Client matter');
    const patch: Partial<typeof clientMatters.$inferInsert> = {};
    for (const k of ['clientNumber', 'matterNumber', 'clientName', 'matterName', 'active'] as const) if (body[k] !== undefined) (patch as Record<string, unknown>)[k] = body[k];
    if (body.policyText !== undefined) patch.policyText = body.policyText;
    if (!Object.keys(patch).length) throw new BadRequestException('Nothing to update');
    const [row] = await getDb().update(clientMatters).set(patch)
      .where(and(eq(clientMatters.id, id), eq(clientMatters.workspaceId, auth.workspace.id))).returning();
    if (!row) throw new NotFoundException('Client matter not found');
    await this.audit.log(auth, 'client_matter.update', { type: 'client_matter', id }, { op: 'update', fields: Object.keys(patch) });
    return toClientMatterDTO(row);
  }

  @Delete('client-matters/:id')
  @Roles('owner', 'admin')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Client matter');
    const del = await getDb().delete(clientMatters).where(and(eq(clientMatters.id, id), eq(clientMatters.workspaceId, auth.workspace.id))).returning({ id: clientMatters.id });
    if (!del.length) throw new NotFoundException('Client matter not found');
    await this.audit.log(auth, 'client_matter.update', { type: 'client_matter', id }, { op: 'delete' });
  }

  /**
   * CSV import. Header row required: client_number, matter_number, client_name, matter_name, policy (the last three
   * optional; matching is by client number + matter number, so a re-import updates names).
   */
  @Post('client-matters/import')
  @Roles('owner', 'admin')
  async importCsv(@Auth() auth: AuthContext, @ZBody(ClientMatterImportSchema) body: z.infer<typeof ClientMatterImportSchema>): Promise<ClientMatterImportResultDTO> {
    const rows = parseCsv(body.csv);
    if (rows.length < 2) throw new BadRequestException('The CSV needs a header row and at least one data row');
    const header = rows[0]!.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
    const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
    const ci = col('client_number', 'client_no', 'client', 'client_id');
    const mi = col('matter_number', 'matter_no', 'matter', 'matter_id');
    if (ci < 0 || mi < 0) throw new BadRequestException('Header must contain client_number and matter_number');
    const cn = col('client_name'); const mn = col('matter_name'); const pi = col('policy', 'policy_text');
    const db = getDb();
    let created = 0; let updated = 0;
    const skipped: ClientMatterImportResultDTO['skipped'] = [];
    const seen = new Set<string>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]!;
      const clientNumber = (r[ci] ?? '').trim(); const matterNumber = (r[mi] ?? '').trim();
      if (!clientNumber || !matterNumber) { skipped.push({ line: i + 1, reason: 'client_number and matter_number are required' }); continue; }
      if (clientNumber.length > 64 || matterNumber.length > 64) { skipped.push({ line: i + 1, reason: 'number too long (max 64)' }); continue; }
      const key = `${clientNumber}\u0000${matterNumber}`;
      if (seen.has(key)) { skipped.push({ line: i + 1, reason: 'duplicate row in file' }); continue; }
      seen.add(key);
      const values = {
        clientName: cn >= 0 ? (r[cn] ?? '').trim().slice(0, 200) : undefined,
        matterName: mn >= 0 ? (r[mn] ?? '').trim().slice(0, 200) : undefined,
        policyText: pi >= 0 && (r[pi] ?? '').trim() ? (r[pi] ?? '').trim().slice(0, 20_000) : undefined,
      };
      const [existing] = await db.select({ id: clientMatters.id }).from(clientMatters).where(and(
        eq(clientMatters.workspaceId, auth.workspace.id), eq(clientMatters.clientNumber, clientNumber), eq(clientMatters.matterNumber, matterNumber))).limit(1);
      const defined = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
      if (existing) {
        if (Object.keys(defined).length) await db.update(clientMatters).set({ ...defined, active: true }).where(eq(clientMatters.id, existing.id));
        else await db.update(clientMatters).set({ active: true }).where(eq(clientMatters.id, existing.id));
        updated++;
      } else {
        await db.insert(clientMatters).values({ workspaceId: auth.workspace.id, clientNumber, matterNumber, ...defined });
        created++;
      }
    }
    await this.audit.log(auth, 'client_matter.import', { type: 'workspace', id: auth.workspace.id }, { created, updated, skipped: skipped.length });
    return { created, updated, skipped };
  }

  // ───────────────────────── tags ─────────────────────────

  /** Tags (or, with clientMatterId null, untags) a thread, project or grid. Needs edit access to it. */
  @Post('client-matters/tag')
  @HttpCode(204)
  async tag(@Auth() auth: AuthContext, @ZBody(TagClientMatterSchema) body: z.infer<typeof TagClientMatterSchema>): Promise<void> {
    const db = getDb();
    if (body.resourceType === 'thread') await this.access.thread(auth, body.resourceId, 'edit');
    else if (body.resourceType === 'project') await this.access.project(auth, body.resourceId, 'edit');
    else await this.access.grid(auth, body.resourceId, 'edit');
    if (body.clientMatterId === null) {
      await db.delete(clientMatterTags).where(and(eq(clientMatterTags.resourceType, body.resourceType), eq(clientMatterTags.resourceId, body.resourceId)));
    } else {
      const [cm] = await db.select({ id: clientMatters.id, active: clientMatters.active }).from(clientMatters)
        .where(and(eq(clientMatters.id, body.clientMatterId), eq(clientMatters.workspaceId, auth.workspace.id))).limit(1);
      if (!cm) throw new NotFoundException('Client matter not found');
      if (!cm.active) throw new BadRequestException('That client matter is inactive');
      await db.insert(clientMatterTags).values({
        workspaceId: auth.workspace.id, resourceType: body.resourceType, resourceId: body.resourceId, clientMatterId: cm.id, taggedBy: auth.user.id,
      }).onConflictDoUpdate({ target: [clientMatterTags.resourceType, clientMatterTags.resourceId], set: { clientMatterId: cm.id, taggedBy: auth.user.id } });
    }
    await this.audit.log(auth, 'client_matter.tag', { type: body.resourceType, id: body.resourceId }, { clientMatterId: body.clientMatterId });
  }

  /** Tag of one resource (`GET client-matters/tag?resourceType=thread&resourceId=...`). */
  @Get('client-matters/tag')
  async getTag(@Auth() auth: AuthContext, @Query('resourceType') t: string, @Query('resourceId') rid: string): Promise<{ clientMatter: ClientMatterDTO | null }> {
    if (t !== 'thread' && t !== 'project' && t !== 'grid') throw new BadRequestException('resourceType must be thread, project or grid');
    if (t === 'thread') await this.access.thread(auth, rid, 'view');
    else if (t === 'project') await this.access.project(auth, rid, 'view');
    else await this.access.grid(auth, rid, 'view');
    const [r] = await getDb().select({ cm: clientMatters }).from(clientMatterTags)
      .innerJoin(clientMatters, eq(clientMatters.id, clientMatterTags.clientMatterId))
      .where(and(eq(clientMatterTags.resourceType, t), eq(clientMatterTags.resourceId, rid))).limit(1);
    return { clientMatter: r ? toClientMatterDTO(r.cm) : null };
  }

  // ───────────────────────── gate and acknowledgement ─────────────────────────

  /** What the Assist composer must show before the first query in this thread. */
  @Get('client-matters/gate')
  async gate(@Auth() auth: AuthContext, @Query('threadId') threadId: string): Promise<ClientMatterGateDTO> {
    await this.access.thread(auth, threadId, 'view');
    const [prior] = await getDb().select({ n: count() }).from(messages).where(eq(messages.threadId, threadId));
    const gate = await resolveGate(auth, threadId);
    // Only the first query of a thread is gated.
    return (prior?.n ?? 0) > 0 ? { ...gate, state: 'ok' } : gate;
  }

  @Post('client-matters/:id/ack')
  @HttpCode(204)
  async acknowledge(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Client matter');
    const [cm] = await getDb().select({ id: clientMatters.id }).from(clientMatters)
      .where(and(eq(clientMatters.id, id), eq(clientMatters.workspaceId, auth.workspace.id))).limit(1);
    if (!cm) throw new NotFoundException('Client matter not found');
    const gov = await loadGovernance(auth.workspace.id);
    await getDb().insert(clientMatterAcks).values({ workspaceId: auth.workspace.id, userId: auth.user.id, clientMatterId: id, policyVersion: gov.policyVersion })
      .onConflictDoNothing();
    await this.audit.log(auth, 'client_matter.ack', { type: 'client_matter', id }, { policyVersion: gov.policyVersion });
  }
}

