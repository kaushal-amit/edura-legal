// Phase 11 — B3: preview terms (accepted once per workspace and terms version), optional AI services (data-handling
// disclosure accepted by an admin before the service can be switched on), the releases panel (preview rollout per
// workspace), and the sensitive-exports capability (per role, and per API key).
import { BadRequestException, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import {
  aiServiceSettings, and, apiKeys, auditEvents, desc, eq, exportPolicies, featureSettings, getDb, gte, inArray, previewTermsAcceptances, sql, users,
} from '@edura/db';
import {
  AI_SERVICE_IDS, AI_SERVICES, AcceptAiServiceSchema, AcceptPreviewTermsSchema, FEATURE_DEFINITIONS, PREVIEW_FEATURE_KEYS, PREVIEW_TERMS_VERSION,
  PREVIEW_USAGE_ACTIONS, SetAiServiceSchema, SetKeySensitiveExportsSchema, UpdateExportPolicySchema, isAiServiceId,
  type AiServiceDTO, type AiServiceId, type AiServiceNoticeDTO, type ApiKeyDTO, type ExportPolicyDTO, type PersonRefDTO,
  type PreviewTermsDTO, type ReleaseFeatureDTO, type ReleasesDTO, type SensitiveExportRole,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, Roles, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { toApiKeyDTO } from '../public-api/keys.js';
import { exportPolicyRoles, roleHasSensitiveExports } from './p11.service.js';

async function peopleById(ids: (string | null)[]): Promise<Map<string, PersonRefDTO>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (!uniq.length) return new Map();
  const rows = await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, uniq));
  return new Map(rows.map((r) => [r.id, r]));
}

/** The subprocessor list, with the configured provider named where the deployment chooses one. */
function resolvedSubprocessors(id: AiServiceId): string[] {
  if (id === 'web_search_provider') {
    const p = (process.env.WEB_SEARCH_PROVIDER ?? '').trim().toLowerCase();
    const names: Record<string, string> = { brave: 'Brave Search API', tavily: 'Tavily Search API' };
    return names[p] ? [names[p]!] : [...AI_SERVICES[id].subprocessors];
  }
  return [...AI_SERVICES[id].subprocessors];
}

@Controller()
export class PreviewP11Controller {
  constructor(private readonly audit: AuditService) {}

  // ───────────────────────── preview terms ─────────────────────────

  @Get('preview/terms')
  @Roles('owner', 'admin')
  async terms(@Auth() auth: AuthContext): Promise<PreviewTermsDTO> {
    const rows = await getDb().select().from(previewTermsAcceptances).where(eq(previewTermsAcceptances.workspaceId, auth.workspace.id))
      .orderBy(desc(previewTermsAcceptances.acceptedAt)).limit(50);
    const who = await peopleById(rows.map((r) => r.acceptedBy));
    const history = rows.map((r) => ({ version: r.termsVersion, acceptedAt: r.acceptedAt.toISOString(), acceptedBy: r.acceptedBy ? who.get(r.acceptedBy) ?? null : null }));
    const current = history.find((h) => h.version === PREVIEW_TERMS_VERSION) ?? null;
    return {
      version: PREVIEW_TERMS_VERSION, accepted: !!current, acceptance: current, history,
      previewFeatures: PREVIEW_FEATURE_KEYS.map((k) => ({ key: k, label: FEATURE_DEFINITIONS[k].label, description: FEATURE_DEFINITIONS[k].description })),
    };
  }

  @Post('preview/terms/accept')
  @HttpCode(200)
  @Roles('owner', 'admin')
  async acceptTerms(@Auth() auth: AuthContext, @ZBody(AcceptPreviewTermsSchema) body: z.infer<typeof AcceptPreviewTermsSchema>): Promise<PreviewTermsDTO> {
    if (body.version !== PREVIEW_TERMS_VERSION) throw new ConflictException('The preview terms have changed. Reload and review the current version.');
    const inserted = await getDb().insert(previewTermsAcceptances)
      .values({ workspaceId: auth.workspace.id, termsVersion: PREVIEW_TERMS_VERSION, acceptedBy: auth.user.id, metadata: { ip: auth.ip } })
      .onConflictDoNothing().returning({ id: previewTermsAcceptances.id });
    if (inserted.length) await this.audit.log(auth, 'preview.terms_accept', { type: 'workspace', id: auth.workspace.id }, { version: PREVIEW_TERMS_VERSION });
    ai().invalidateFeatureCache(auth.workspace.id);
    return this.terms(auth);
  }

  // ───────────────────────── optional AI services ─────────────────────────

  private async serviceList(workspaceId: string): Promise<AiServiceDTO[]> {
    const rows = await getDb().select().from(aiServiceSettings).where(eq(aiServiceSettings.workspaceId, workspaceId));
    const byId = new Map(rows.map((r) => [r.serviceId, r]));
    const who = await peopleById(rows.map((r) => r.acceptedBy));
    return AI_SERVICE_IDS.map((id) => {
      const def = AI_SERVICES[id];
      const r = byId.get(id);
      const current = !!r && r.acceptedVersion === def.version;
      return {
        ...def, subprocessors: resolvedSubprocessors(id),
        status: !current ? 'not_accepted' : r!.enabled ? 'enabled' : 'disabled',
        needsReacceptance: !!r?.acceptedVersion && !current,
        acceptedVersion: r?.acceptedVersion ?? null, acceptedAt: r?.acceptedAt?.toISOString() ?? null,
        acceptedBy: r?.acceptedBy ? who.get(r.acceptedBy) ?? null : null,
        featureLabels: def.features.map((f) => FEATURE_DEFINITIONS[f].label),
      };
    });
  }

  @Get('ai-services')
  @Roles('owner', 'admin')
  services(@Auth() auth: AuthContext): Promise<AiServiceDTO[]> {
    return this.serviceList(auth.workspace.id);
  }

  /** For every member: which optional services are on (the web shows a notice where a service is used). */
  @Get('ai-services/notices')
  async notices(@Auth() auth: AuthContext): Promise<AiServiceNoticeDTO[]> {
    const gates = await ai().previewGates(auth.workspace.id);
    return AI_SERVICE_IDS.map((id) => ({
      id, name: AI_SERVICES[id].name, enabled: gates.services.has(id), region: AI_SERVICES[id].region,
      dataHandling: AI_SERVICES[id].dataHandling, subprocessors: resolvedSubprocessors(id),
    }));
  }

  /** Accept the current disclosure (and switch the service on). Recorded and audited. */
  @Post('ai-services/:id/accept')
  @HttpCode(200)
  @Roles('owner', 'admin')
  async accept(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(AcceptAiServiceSchema) body: z.infer<typeof AcceptAiServiceSchema>): Promise<AiServiceDTO[]> {
    if (!isAiServiceId(id)) throw new NotFoundException('Unknown service');
    const def = AI_SERVICES[id];
    if (body.version !== def.version) throw new ConflictException('The data-handling details of this service have changed. Reload and review them.');
    const now = new Date();
    await getDb().insert(aiServiceSettings).values({
      workspaceId: auth.workspace.id, serviceId: id, enabled: true, acceptedVersion: def.version, acceptedBy: auth.user.id, acceptedAt: now, updatedBy: auth.user.id, updatedAt: now,
    }).onConflictDoUpdate({
      target: [aiServiceSettings.workspaceId, aiServiceSettings.serviceId],
      set: { enabled: true, acceptedVersion: def.version, acceptedBy: auth.user.id, acceptedAt: now, updatedBy: auth.user.id, updatedAt: now },
    });
    await this.audit.log(auth, 'ai_service.accept', { type: 'ai_service', id }, {
      version: def.version, region: def.region, retention: def.retention, subprocessors: resolvedSubprocessors(id), hipaaEligible: def.hipaaEligible,
    });
    ai().invalidateFeatureCache(auth.workspace.id);
    return this.serviceList(auth.workspace.id);
  }

  /** Switch an accepted service on or off. Switching on needs an acceptance of the current disclosure. */
  @Put('ai-services/:id')
  @Roles('owner', 'admin')
  async set(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SetAiServiceSchema) body: z.infer<typeof SetAiServiceSchema>): Promise<AiServiceDTO[]> {
    if (!isAiServiceId(id)) throw new NotFoundException('Unknown service');
    const db = getDb();
    const [row] = await db.select().from(aiServiceSettings).where(and(eq(aiServiceSettings.workspaceId, auth.workspace.id), eq(aiServiceSettings.serviceId, id))).limit(1);
    if (body.enabled && row?.acceptedVersion !== AI_SERVICES[id].version) throw new ForbiddenException('Review and accept the data-handling details before switching this service on');
    if (row) {
      await db.update(aiServiceSettings).set({ enabled: body.enabled, updatedBy: auth.user.id, updatedAt: new Date() }).where(eq(aiServiceSettings.id, row.id));
      await this.audit.log(auth, 'ai_service.update', { type: 'ai_service', id }, { enabled: body.enabled });
    }
    ai().invalidateFeatureCache(auth.workspace.id);
    return this.serviceList(auth.workspace.id);
  }

  // ───────────────────────── releases (preview rollout) ─────────────────────────

  @Get('admin/releases')
  @Roles('owner', 'admin')
  async releases(@Auth() auth: AuthContext): Promise<ReleasesDTO> {
    const db = getDb();
    const [gates, settings] = await Promise.all([
      ai().previewGates(auth.workspace.id),
      db.select().from(featureSettings).where(and(eq(featureSettings.workspaceId, auth.workspace.id), inArray(featureSettings.key, PREVIEW_FEATURE_KEYS))),
    ]);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const actions = [...new Set(PREVIEW_FEATURE_KEYS.flatMap((k) => PREVIEW_USAGE_ACTIONS[k] ?? []))];
    const usage = actions.length ? await db.select({
      action: auditEvents.action, n: sql<number>`count(*)::int`, users: sql<string[]>`array_agg(distinct ${auditEvents.userId})`,
    }).from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, auth.workspace.id), gte(auditEvents.createdAt, since), inArray(auditEvents.action, actions as never[])))
      .groupBy(auditEvents.action) : [];
    const byAction = new Map(usage.map((u) => [u.action, u]));
    const byKey = new Map(settings.map((s) => [s.key, s]));
    const features: ReleaseFeatureDTO[] = PREVIEW_FEATURE_KEYS.map((key) => {
      const def = FEATURE_DEFINITIONS[key];
      const s = byKey.get(key);
      const enabled = s ? s.enabled : def.defaultEnabled;
      const state = !gates.termsAccepted ? 'terms_required' : !enabled ? 'off' : s?.scope === 'groups' ? 'groups' : 'workspace';
      let n = 0; const people = new Set<string>();
      for (const a of PREVIEW_USAGE_ACTIONS[key] ?? []) {
        const u = byAction.get(a as never);
        if (!u) continue;
        n += Number(u.n);
        for (const id of u.users ?? []) if (id) people.add(id);
      }
      return {
        key, label: def.label, description: def.description, stage: 'preview', state,
        groupCount: s?.scope === 'groups' ? (s.groupIds ?? []).length : 0, usage30d: { actions: n, users: people.size },
        updatedAt: s?.updatedAt?.toISOString() ?? null,
      };
    });
    return { termsVersion: PREVIEW_TERMS_VERSION, termsAccepted: gates.termsAccepted, features };
  }

  // ───────────────────────── sensitive exports ─────────────────────────

  @Get('admin/export-policy')
  @AllowViewer()
  async exportPolicy(@Auth() auth: AuthContext): Promise<ExportPolicyDTO> {
    const p = await exportPolicyRoles(auth.workspace.id);
    return { roles: p.roles, canExport: await roleHasSensitiveExports(auth.workspace.id, auth.role), updatedAt: p.updatedAt?.toISOString() ?? null };
  }

  /** Owners only: an admin must not be able to grant themselves the capability. */
  @Put('admin/export-policy')
  @Roles('owner')
  async updateExportPolicy(@Auth() auth: AuthContext, @ZBody(UpdateExportPolicySchema) body: z.infer<typeof UpdateExportPolicySchema>): Promise<ExportPolicyDTO> {
    const roles = [...new Set(body.roles)] as SensitiveExportRole[];
    const now = new Date();
    await getDb().insert(exportPolicies).values({ workspaceId: auth.workspace.id, sensitiveExportRoles: roles, updatedBy: auth.user.id, updatedAt: now })
      .onConflictDoUpdate({ target: exportPolicies.workspaceId, set: { sensitiveExportRoles: roles, updatedBy: auth.user.id, updatedAt: now } });
    await this.audit.log(auth, 'export.policy_update', { type: 'workspace', id: auth.workspace.id }, { roles });
    return this.exportPolicy(auth);
  }

  /** Grant or remove the capability on one API key (admins holding the capability themselves). */
  @Put('api-keys/:id/sensitive-exports')
  @Roles('owner', 'admin')
  async setKeyCapability(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SetKeySensitiveExportsSchema) body: z.infer<typeof SetKeySensitiveExportsSchema>): Promise<ApiKeyDTO> {
    assertUuid(id, 'API key');
    if (!isAdminRole(auth.role) || !(await roleHasSensitiveExports(auth.workspace.id, auth.role))) {
      throw new ForbiddenException('Your role does not hold the sensitive-exports capability');
    }
    const db = getDb();
    const [row] = await db.select().from(apiKeys).where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('API key not found');
    if (row.revokedAt) throw new BadRequestException('This key has been revoked');
    const metadata = { ...(row.metadata ?? {}), sensitiveExports: body.enabled };
    const [saved] = await db.update(apiKeys).set({ metadata }).where(eq(apiKeys.id, id)).returning();
    await this.audit.log(auth, 'api_key.sensitive_exports', { type: 'api_key', id }, { enabled: body.enabled, prefix: row.prefix });
    const [creator] = row.createdBy ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, row.createdBy)) : [];
    return toApiKeyDTO(saved!, creator ?? null);
  }
}
