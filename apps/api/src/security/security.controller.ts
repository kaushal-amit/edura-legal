// Phase 5 — Enterprise hardening (agent S): Settings → Security. Admin only.
import { BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put } from '@nestjs/common';
import { and, dlpPolicies, eq, getDb, siemDestinations, usageLimits, workspaces } from '@edura/db';
import {
  CreateSiemDestinationSchema, CreateUsageLimitSchema, DlpTestSchema, KeyConfigSchema, RotateKeySchema, SecurityEventsQuerySchema,
  UpdateDlpPolicySchema, UpdateRegionSchema, UpdateSiemDestinationSchema, UpdateUsageLimitSchema,
  type CreateSiemDestinationInput, type CreateUsageLimitInput, type DlpPolicyDTO, type DlpTestResultDTO, type KeyConfigInput, type KeyTestResultDTO,
  type RotateKeyInput, type SecurityDashboardDTO, type SecurityEventCategory, type SecurityEventDTO, type SecurityKeyDTO, type SecurityRegion,
  type SecurityRegionDTO, type SiemDestinationDTO, type SiemTestResultDTO, type UpdateDlpPolicyInput, type UpdateRegionInput,
  type UpdateSiemDestinationInput, type UpdateUsageLimitInput, type UsageLimitDTO, type UsageLimitsResponseDTO,
} from '@edura/shared';
import { enqueueSiem } from '@edura/queue';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { SecurityService } from './security.service.js';

/** Provider refusals while configuring are the admin's to fix: 400 with the provider's (secret-free) message. */
function asBadRequest(err: unknown): never {
  const e = err as Error & { status?: number };
  if (e?.name === 'KeyProviderError' || e?.name === 'SecurityConfigError') throw new BadRequestException(e.message);
  throw err;
}

@Controller('security')
@Roles('owner', 'admin')
export class SecurityController {
  constructor(private readonly audit: AuditService, private readonly svc: SecurityService) {}

  // ───────────── dashboard ─────────────

  @Get('overview')
  overview(@Auth() auth: AuthContext): Promise<SecurityDashboardDTO> {
    return this.svc.dashboard(auth);
  }

  @Get('events')
  events(@Auth() auth: AuthContext, @ZQuery(SecurityEventsQuerySchema) q: { days: number; category?: SecurityEventCategory; limit: number }): Promise<SecurityEventDTO[]> {
    return this.svc.events(auth.workspace.id, q.days, q.category, q.limit);
  }

  // ───────────── customer-managed keys ─────────────

  @Get('keys')
  keys(@Auth() auth: AuthContext): Promise<SecurityKeyDTO> {
    return ai().getKeyStatus(auth.workspace.id);
  }

  /** Wrap + unwrap round trip with the given settings; nothing is saved. */
  @Post('keys/test')
  @HttpCode(200)
  async testKey(@Auth() auth: AuthContext, @ZBody(KeyConfigSchema) body: KeyConfigInput): Promise<KeyTestResultDTO> {
    try {
      return await ai().testKeyConfig(auth.workspace.id, body);
    } catch (err) { return asBadRequest(err); }
  }

  /** Configure and enable: the data key is re-wrapped with the customer key; files are not re-encrypted. */
  @Put('keys')
  async configureKey(@Auth() auth: AuthContext, @ZBody(KeyConfigSchema) body: KeyConfigInput): Promise<SecurityKeyDTO> {
    const before = await ai().getKeyStatus(auth.workspace.id);
    try {
      await ai().enableCustomerKey(auth.workspace.id, body);
    } catch (err) { asBadRequest(err); }
    const after = await ai().getKeyStatus(auth.workspace.id);
    await this.audit.log(auth, 'security.key_configure', { type: 'workspace_key', id: auth.workspace.id }, {
      op: 'enable', provider: body.provider, keyRef: after.keyRef, previousProvider: before.provider,
    });
    return after;
  }

  @Post('keys/rotate')
  @HttpCode(200)
  async rotateKey(@Auth() auth: AuthContext, @ZBody(RotateKeySchema) body: RotateKeyInput): Promise<SecurityKeyDTO> {
    const before = await ai().getKeyStatus(auth.workspace.id);
    if (before.provider === 'local') throw new BadRequestException('Configure a customer-managed key first');
    try {
      await ai().rotateCustomerKey(auth.workspace.id, body.keyRef);
    } catch (err) { asBadRequest(err); }
    const after = await ai().getKeyStatus(auth.workspace.id);
    await this.audit.log(auth, 'security.key_rotate', { type: 'workspace_key', id: auth.workspace.id }, {
      provider: after.provider, keyRef: after.keyRef, previousKeyRef: before.keyRef,
    });
    return after;
  }

  @Post('keys/check')
  @HttpCode(200)
  checkKey(@Auth() auth: AuthContext): Promise<SecurityKeyDTO> {
    return ai().checkCustomerKey(auth.workspace.id);
  }

  /** Back to the platform-managed key (needs the customer key to still answer). */
  @Delete('keys')
  async disableKey(@Auth() auth: AuthContext): Promise<SecurityKeyDTO> {
    const before = await ai().getKeyStatus(auth.workspace.id);
    if (before.provider === 'local') return before;
    await ai().disableCustomerKey(auth.workspace.id);
    await this.audit.log(auth, 'security.key_configure', { type: 'workspace_key', id: auth.workspace.id }, { op: 'disable', previousProvider: before.provider, previousKeyRef: before.keyRef });
    return ai().getKeyStatus(auth.workspace.id);
  }

  // ───────────── region ─────────────

  @Get('region')
  async region(@Auth() auth: AuthContext): Promise<SecurityRegionDTO> {
    const region = (auth.workspace.region || 'us') as SecurityRegion;
    const fileCount = await ai().workspaceFileCount(auth.workspace.id);
    return { region, canChange: fileCount === 0, fileCount, current: ai().regionLocation(region), options: ai().allRegionLocations() };
  }

  @Put('region')
  async setRegion(@Auth() auth: AuthContext, @ZBody(UpdateRegionSchema) body: UpdateRegionInput): Promise<SecurityRegionDTO> {
    const previous = auth.workspace.region || 'us';
    if (body.region !== previous) {
      const n = await ai().workspaceFileCount(auth.workspace.id);
      if (n > 0) throw new BadRequestException(`The region can only change while the workspace has no files (it has ${n}).`);
      await getDb().update(workspaces).set({ region: body.region }).where(eq(workspaces.id, auth.workspace.id));
      ai().invalidateWorkspaceRegion(auth.workspace.id);
      await this.audit.log(auth, 'security.region_update', { type: 'workspace', id: auth.workspace.id }, { from: previous, to: body.region });
    }
    return this.region({ ...auth, workspace: { ...auth.workspace, region: body.region } });
  }

  // ───────────── DLP ─────────────

  @Get('dlp')
  async dlp(@Auth() auth: AuthContext): Promise<DlpPolicyDTO> {
    const [row] = await getDb().select().from(dlpPolicies).where(eq(dlpPolicies.workspaceId, auth.workspace.id)).limit(1);
    return ai().dlpPolicyDTO(row);
  }

  @Put('dlp')
  async setDlp(@Auth() auth: AuthContext, @ZBody(UpdateDlpPolicySchema) body: UpdateDlpPolicyInput): Promise<DlpPolicyDTO> {
    const bad = ai().dlpValidateCustomPatterns(body.customPatterns);
    if (bad) throw new BadRequestException(bad);
    const values = {
      mode: body.mode, detectors: [...new Set(body.detectors)], customPatterns: body.customPatterns as Record<string, unknown>[],
      scope: body.scope as Record<string, boolean>, allowList: [...new Set(body.allowList)], updatedAt: new Date(),
    };
    const [row] = await getDb().insert(dlpPolicies).values({ workspaceId: auth.workspace.id, ...values })
      .onConflictDoUpdate({ target: dlpPolicies.workspaceId, set: values }).returning();
    ai().invalidateDlpPolicy(auth.workspace.id);
    // Settings only — never sample values.
    await this.audit.log(auth, 'security.dlp_update', { type: 'dlp_policy', id: auth.workspace.id }, {
      mode: body.mode, detectors: values.detectors, customPatterns: body.customPatterns.map((p) => p.name), scope: body.scope, allowListSize: values.allowList.length,
    });
    return ai().dlpPolicyDTO(row);
  }

  /** Preview a sample with the saved policy (or the policy in the request body's `policy`, not saved). */
  @Post('dlp/test')
  @HttpCode(200)
  async testDlp(@Auth() auth: AuthContext, @ZBody(DlpTestSchema.extend({ policy: UpdateDlpPolicySchema.optional() })) body: { text: string; policy?: UpdateDlpPolicyInput }): Promise<DlpTestResultDTO> {
    let policy;
    if (body.policy) {
      const bad = ai().dlpValidateCustomPatterns(body.policy.customPatterns);
      if (bad) throw new BadRequestException(bad);
      policy = { ...body.policy, scope: { ...ai().DEFAULT_DLP_SCOPE, ...body.policy.scope } };
    } else {
      const [row] = await getDb().select().from(dlpPolicies).where(eq(dlpPolicies.workspaceId, auth.workspace.id)).limit(1);
      const dto = ai().dlpPolicyDTO(row);
      policy = { ...dto };
    }
    return ai().previewDlp(body.text, policy);
  }

  // ───────────── SIEM ─────────────

  private async siemRow(auth: AuthContext, id: string): Promise<typeof siemDestinations.$inferSelect> {
    assertUuid(id, 'Destination');
    const [row] = await getDb().select().from(siemDestinations)
      .where(and(eq(siemDestinations.id, id), eq(siemDestinations.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Destination not found');
    return row;
  }

  @Get('siem')
  async listSiem(@Auth() auth: AuthContext): Promise<SiemDestinationDTO[]> {
    const rows = await getDb().select().from(siemDestinations).where(eq(siemDestinations.workspaceId, auth.workspace.id)).orderBy(siemDestinations.createdAt);
    return Promise.all(rows.map(async (r) => this.svc.siemDTO(r, await ai().pendingSiemEvents(r))));
  }

  @Post('siem')
  @HttpCode(201)
  async createSiem(@Auth() auth: AuthContext, @ZBody(CreateSiemDestinationSchema) body: CreateSiemDestinationInput): Promise<SiemDestinationDTO> {
    try { ai().validateSiemConfig(body.kind, body.endpoint, body.options); } catch (err) { throw new BadRequestException((err as Error).message); }
    const start = new Date(Date.now() - body.backfillDays * 86_400_000);
    const [row] = await getDb().insert(siemDestinations).values({
      workspaceId: auth.workspace.id, kind: body.kind, name: body.name, endpoint: body.endpoint, secretEnc: ai().sealSiemSecret(body.secret),
      cursor: { createdAt: start.toISOString(), id: '' }, enabled: true, status: 'idle', metadata: { options: body.options },
    }).returning();
    await this.audit.log(auth, 'security.siem_configure', { type: 'siem_destination', id: row!.id }, { op: 'create', kind: body.kind, name: body.name, backfillDays: body.backfillDays });
    return this.svc.siemDTO(row!, await ai().pendingSiemEvents(row!));
  }

  @Patch('siem/:id')
  async updateSiem(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateSiemDestinationSchema) body: UpdateSiemDestinationInput): Promise<SiemDestinationDTO> {
    const row = await this.siemRow(auth, id);
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    const options = body.options ?? ai().siemOptions(row);
    try { ai().validateSiemConfig(row.kind, body.endpoint ?? row.endpoint, options); } catch (err) { throw new BadRequestException((err as Error).message); }
    const [updated] = await getDb().update(siemDestinations).set({
      ...(body.name ? { name: body.name } : {}), ...(body.endpoint ? { endpoint: body.endpoint } : {}),
      ...(body.secret ? { secretEnc: ai().sealSiemSecret(body.secret) } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      // A config change clears the backoff so the next tick retries immediately.
      metadata: { ...meta, options, failures: 0, nextAttemptAt: null }, updatedAt: new Date(),
    }).where(eq(siemDestinations.id, row.id)).returning();
    await this.audit.log(auth, 'security.siem_configure', { type: 'siem_destination', id: row.id }, {
      op: 'update', fields: Object.keys(body).filter((k) => k !== 'secret').concat(body.secret ? ['secret'] : []),
    });
    return this.svc.siemDTO(updated!, await ai().pendingSiemEvents(updated!));
  }

  @Delete('siem/:id')
  @HttpCode(204)
  async deleteSiem(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.siemRow(auth, id);
    await getDb().delete(siemDestinations).where(eq(siemDestinations.id, row.id));
    await this.audit.log(auth, 'security.siem_configure', { type: 'siem_destination', id: row.id }, { op: 'delete', kind: row.kind, name: row.name });
  }

  @Post('siem/:id/test')
  @HttpCode(200)
  async testSiem(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SiemTestResultDTO> {
    const row = await this.siemRow(auth, id);
    const res = await ai().sendSiemTestEvent(row, { id: auth.user.id, email: auth.user.email });
    await this.audit.log(auth, 'security.siem_test', { type: 'siem_destination', id: row.id }, { ok: res.ok, status: res.status });
    return res;
  }

  /** Ship now (clears the backoff); the worker delivers. */
  @Post('siem/:id/ship')
  @HttpCode(202)
  async shipSiem(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: boolean }> {
    const row = await this.siemRow(auth, id);
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    await getDb().update(siemDestinations).set({ metadata: { ...meta, nextAttemptAt: null } }).where(eq(siemDestinations.id, row.id));
    await enqueueSiem({ destinationId: row.id });
    return { queued: true };
  }

  // ───────────── usage limits ─────────────

  private async limitRow(auth: AuthContext, id: string): Promise<typeof usageLimits.$inferSelect> {
    assertUuid(id, 'Limit');
    const [row] = await getDb().select().from(usageLimits).where(and(eq(usageLimits.id, id), eq(usageLimits.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Limit not found');
    return row;
  }

  private async names(auth: AuthContext): Promise<Map<string, string>> {
    return new Map((await this.svc.memberNames(auth.workspace.id)).map((m) => [m.id, m.name]));
  }

  @Get('limits')
  async limits(@Auth() auth: AuthContext): Promise<UsageLimitsResponseDTO> {
    const rows = await getDb().select().from(usageLimits).where(eq(usageLimits.workspaceId, auth.workspace.id)).orderBy(usageLimits.createdAt);
    const members = await this.svc.memberNames(auth.workspace.id);
    const names = new Map(members.map((m) => [m.id, m.name]));
    return { limits: await Promise.all(rows.map((r) => this.svc.limitDTO(r, names))), features: await this.svc.knownFeatures(auth.workspace.id), members };
  }

  @Post('limits')
  @HttpCode(201)
  async createLimit(@Auth() auth: AuthContext, @ZBody(CreateUsageLimitSchema) body: CreateUsageLimitInput): Promise<UsageLimitDTO> {
    if (body.scope === 'user') {
      const members = await this.svc.memberNames(auth.workspace.id);
      if (!members.some((m) => m.id === body.subject)) throw new BadRequestException('That user is not a member of this workspace');
    }
    const [row] = await getDb().insert(usageLimits).values({
      workspaceId: auth.workspace.id, scope: body.scope, subject: body.scope === 'workspace' ? null : body.subject ?? null, period: body.period,
      maxTokens: body.maxTokens ?? null, maxCostUsd: body.maxCostUsd == null ? null : String(body.maxCostUsd), action: body.action, enabled: body.enabled,
    }).returning();
    ai().invalidateUsageLimits(auth.workspace.id);
    await this.audit.log(auth, 'security.limit_update', { type: 'usage_limit', id: row!.id }, { op: 'create', scope: body.scope, subject: row!.subject, period: body.period, maxTokens: body.maxTokens ?? null, maxCostUsd: body.maxCostUsd ?? null, action: body.action });
    return this.svc.limitDTO(row!, await this.names(auth));
  }

  @Patch('limits/:id')
  async updateLimit(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateUsageLimitSchema) body: UpdateUsageLimitInput): Promise<UsageLimitDTO> {
    const row = await this.limitRow(auth, id);
    const maxTokens = body.maxTokens !== undefined ? body.maxTokens : row.maxTokens;
    const maxCost = body.maxCostUsd !== undefined ? body.maxCostUsd : row.maxCostUsd;
    if (maxTokens == null && maxCost == null) throw new BadRequestException('Set a token or a cost limit');
    const [updated] = await getDb().update(usageLimits).set({
      ...(body.period ? { period: body.period } : {}), ...(body.action ? { action: body.action } : {}), ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.maxTokens !== undefined ? { maxTokens: body.maxTokens } : {}),
      ...(body.maxCostUsd !== undefined ? { maxCostUsd: body.maxCostUsd == null ? null : String(body.maxCostUsd) } : {}),
      // Changing the limit re-arms the once-per-period notification.
      metadata: { ...(row.metadata ?? {}), hitPeriod: null }, updatedAt: new Date(),
    }).where(eq(usageLimits.id, row.id)).returning();
    ai().invalidateUsageLimits(auth.workspace.id);
    await this.audit.log(auth, 'security.limit_update', { type: 'usage_limit', id: row.id }, { op: 'update', ...body });
    return this.svc.limitDTO(updated!, await this.names(auth));
  }

  @Delete('limits/:id')
  @HttpCode(204)
  async deleteLimit(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.limitRow(auth, id);
    await getDb().delete(usageLimits).where(eq(usageLimits.id, row.id));
    ai().invalidateUsageLimits(auth.workspace.id);
    await this.audit.log(auth, 'security.limit_update', { type: 'usage_limit', id: row.id }, { op: 'delete', scope: row.scope, subject: row.subject });
  }
}
