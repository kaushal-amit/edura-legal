import { BadRequestException, Controller, ForbiddenException, Get, Put } from '@nestjs/common';
import type { z } from 'zod';
import { and, eq, featureSettings, getDb, groups, inArray } from '@edura/db';
import {
  FEATURE_DEFINITIONS, FEATURE_KEYS, PREVIEW_FEATURE_KEYS, UpdateFeaturesSchema, featureStage, servicesForFeature,
  type AdminFeatureDTO, type FeatureFlagsDTO,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

/** G1: the caller's effective flags (GET /features) and the admin editor (GET/PUT /admin/features). */
@Controller()
export class FeaturesController {
  constructor(private readonly audit: AuditService) {}

  @Get('features')
  async mine(@Auth() auth: AuthContext): Promise<FeatureFlagsDTO> {
    // Phase 11 — B1: `locked` = off because of the plan (the web shows an upgrade prompt instead of hiding it).
    const [flags, locked, gates] = await Promise.all([
      ai().featureFlagsFor(auth.workspace.id, auth.user.id), ai().planLockedFeatures(auth.workspace.id), ai().previewGates(auth.workspace.id),
    ]);
    // Phase 11 — B3: preview badges, and features waiting for an optional AI service to be accepted.
    return { flags, locked, preview: PREVIEW_FEATURE_KEYS, servicesPending: ai().featuresPendingServices(gates.services, FEATURE_KEYS) };
  }

  private async adminList(workspaceId: string): Promise<AdminFeatureDTO[]> {
    const rows = await getDb().select().from(featureSettings).where(eq(featureSettings.workspaceId, workspaceId));
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const gates = await ai().previewGates(workspaceId); // Phase 11 — B3
    return FEATURE_KEYS.map((key) => {
      const def = FEATURE_DEFINITIONS[key];
      const row = byKey.get(key);
      const stage = featureStage(key);
      return {
        key, label: def.label, description: def.description, defaultEnabled: def.defaultEnabled,
        enabled: row ? row.enabled : def.defaultEnabled, scope: row?.scope ?? 'workspace', groupIds: row?.groupIds ?? [],
        customized: !!row, updatedAt: row ? iso(row.updatedAt) : null,
        stage, previewTermsAccepted: stage === 'preview' ? gates.termsAccepted : undefined,
        servicesPending: servicesForFeature(key).filter((s) => !gates.services.has(s)),
      };
    });
  }

  @Get('admin/features')
  @Roles('owner', 'admin')
  list(@Auth() auth: AuthContext): Promise<AdminFeatureDTO[]> {
    return this.adminList(auth.workspace.id);
  }

  @Put('admin/features')
  @Roles('owner', 'admin')
  async update(@Auth() auth: AuthContext, @ZBody(UpdateFeaturesSchema) body: z.infer<typeof UpdateFeaturesSchema>): Promise<AdminFeatureDTO[]> {
    const wanted = new Map(body.features.map((f) => [f.key, f]));
    const groupIds = [...new Set([...wanted.values()].flatMap((f) => f.groupIds))];
    if (groupIds.length) {
      const found = await getDb().select({ id: groups.id }).from(groups)
        .where(and(eq(groups.workspaceId, auth.workspace.id), inArray(groups.id, groupIds)));
      if (found.length !== groupIds.length) throw new BadRequestException('Unknown group');
    }
    const before = await this.adminList(auth.workspace.id);
    // Phase 11 — B3: a preview feature can only be switched on once the workspace accepted the current preview terms.
    const needsTerms = [...wanted.values()].filter((f) => f.enabled && featureStage(f.key) === 'preview' && !before.find((b) => b.key === f.key)?.previewTermsAccepted);
    if (needsTerms.length) {
      throw new ForbiddenException(`Accept the preview terms before enabling ${needsTerms.map((f) => FEATURE_DEFINITIONS[f.key].label).join(', ')}`);
    }
    const db = getDb();
    const changed: Array<{ key: string; enabled: boolean; scope: string; groups: number }> = [];
    for (const f of wanted.values()) {
      const prev = before.find((b) => b.key === f.key)!;
      const gids = f.scope === 'groups' ? [...new Set(f.groupIds)] : [];
      if (prev.customized && prev.enabled === f.enabled && prev.scope === f.scope && JSON.stringify([...prev.groupIds].sort()) === JSON.stringify([...gids].sort())) continue;
      await db.insert(featureSettings).values({
        workspaceId: auth.workspace.id, key: f.key, enabled: f.enabled, scope: f.scope, groupIds: gids, updatedBy: auth.user.id,
      }).onConflictDoUpdate({
        target: [featureSettings.workspaceId, featureSettings.key],
        set: { enabled: f.enabled, scope: f.scope, groupIds: gids, updatedBy: auth.user.id, updatedAt: new Date() },
      });
      changed.push({ key: f.key, enabled: f.enabled, scope: f.scope, groups: gids.length });
    }
    ai().invalidateFeatureCache(auth.workspace.id);
    if (changed.length) await this.audit.log(auth, 'feature.update', { type: 'workspace', id: auth.workspace.id }, { changed });
    return this.adminList(auth.workspace.id);
  }
}
