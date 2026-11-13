import { BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { and, eq, getDb, isNull, or, sampleResources, userUiPreferences, workflowPins, workflows } from '@edura/db';
import {
  ActivationDismissSchema, ActivationOrgTypeSchema, ActivationProfileSchema, NAV_MODES, UiPreferencesSchema, type NavMode, type UiPreferencesDTO, STARTER_PACKS, type ActivationStateDTO, type SampleRemovalResultDTO,
  type StarterPackId, type StarterPackResultDTO, type WorkflowPinDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { AllowViewer, Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { ActivationService } from './activation.service.js';
import { StarterPacksService } from './starter-packs.service.js';

const packOf = (id: string): StarterPackId => {
  const pack = id.replace(/-/g, '_') as StarterPackId;
  if (!STARTER_PACKS.includes(pack)) throw new BadRequestException('Unknown starter pack');
  return pack;
};

/** Phase 13 — A1: the setup checklist and starter packs. Viewers and guests get an empty, hidden checklist. */
@Controller('activation')
export class ActivationController {
  constructor(private readonly svc: ActivationService, private readonly packs: StarterPacksService) {}

  @Get()
  async state(@Auth() auth: AuthContext): Promise<ActivationStateDTO> {
    return this.svc.state(auth);
  }

  /** Hide (or bring back) the checklist: the workspace one for owners and admins, their own for members. */
  @Post('dismiss')
  @HttpCode(200)
  async dismiss(@Auth() auth: AuthContext, @ZBody(ActivationDismissSchema) body: z.infer<typeof ActivationDismissSchema>): Promise<ActivationStateDTO> {
    if (!this.svc.scopeOf(auth)) throw new ForbiddenException('There is no setup checklist for your role');
    await this.svc.setDismissed(auth, body.dismissed);
    return this.svc.state(auth);
  }

  @Put('profile')
  @Roles('owner', 'admin')
  async profile(@Auth() auth: AuthContext, @ZBody(ActivationProfileSchema) body: z.infer<typeof ActivationProfileSchema>): Promise<ActivationStateDTO> {
    await this.svc.setProfile(auth, body.profile);
    return this.svc.state(auth);
  }

  /** First-run question: what kind of team the workspace is for (picks the checklist variant and the pack offered). */
  @Post('org-type')
  @Roles('owner', 'admin')
  @HttpCode(200)
  async orgType(@Auth() auth: AuthContext, @ZBody(ActivationOrgTypeSchema) body: z.infer<typeof ActivationOrgTypeSchema>): Promise<ActivationStateDTO> {
    await this.svc.setOrgType(auth, body.orgType);
    return this.svc.state(auth);
  }

  /** Loads a starter pack (in-house or law-firm). Idempotent: a loaded pack is not created twice. */
  @Post('starter-packs/:pack')
  @Roles('owner', 'admin')
  @HttpCode(200)
  async load(@Auth() auth: AuthContext, @Param('pack') id: string): Promise<StarterPackResultDTO> {
    const pack = packOf(id);
    const res = await this.packs.load(auth, pack);
    // The checklist follows the pack that was loaded first (a firm loading the law-firm pack sees the firm steps).
    if (res.created) {
      const state = await this.svc.state(auth);
      if (state.scope === 'workspace' && state.done === 0 && state.packs.filter((p) => p.loaded).length === 1) await this.svc.setProfile(auth, pack);
    }
    return { pack, created: res.created, counts: res.counts, state: await this.svc.state(auth) };
  }

  /** "Remove sample content": deletes everything every starter pack created, in one go. */
  @Delete('samples')
  @Roles('owner', 'admin')
  async removeSamples(@Auth() auth: AuthContext): Promise<SampleRemovalResultDTO> {
    const removed = await this.packs.removeAll(auth);
    return { removed, state: await this.svc.state(auth) };
  }
}

/** Phase 13 — A1: workflows pinned to the top of the Workflows page for the whole workspace. */
@Controller('workflow-pins')
export class WorkflowPinsController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<WorkflowPinDTO[]> {
    const db = getDb();
    const pins = await db.select().from(workflowPins).where(eq(workflowPins.workspaceId, auth.workspace.id));
    const samples = new Set((await db.select({ id: sampleResources.resourceId }).from(sampleResources)
      .where(and(eq(sampleResources.workspaceId, auth.workspace.id), eq(sampleResources.resourceType, 'workflow_pin')))).map((r) => r.id));
    return pins.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((p) => ({ workflowId: p.workflowId, pinnedAt: p.createdAt.toISOString(), sample: samples.has(p.workflowId) }));
  }

  @Put(':workflowId')
  async pin(@Auth() auth: AuthContext, @Param('workflowId') workflowId: string): Promise<WorkflowPinDTO[]> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot pin workflows');
    assertUuid(workflowId, 'Workflow');
    const db = getDb();
    const [wf] = await db.select({ id: workflows.id }).from(workflows)
      .where(and(eq(workflows.id, workflowId), or(isNull(workflows.workspaceId), eq(workflows.workspaceId, auth.workspace.id)))).limit(1);
    if (!wf) throw new NotFoundException('Workflow not found');
    const [row] = await db.insert(workflowPins).values({ workspaceId: auth.workspace.id, workflowId, pinnedBy: auth.user.id }).onConflictDoNothing().returning();
    if (row) await this.audit.log(auth, 'workflow.pin', { type: 'workflow', id: workflowId });
    return this.list(auth);
  }

  @Delete(':workflowId')
  async unpin(@Auth() auth: AuthContext, @Param('workflowId') workflowId: string): Promise<WorkflowPinDTO[]> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot unpin workflows');
    assertUuid(workflowId, 'Workflow');
    const db = getDb();
    const gone = await db.delete(workflowPins).where(and(eq(workflowPins.workspaceId, auth.workspace.id), eq(workflowPins.workflowId, workflowId))).returning();
    // An unpinned sample pin is no longer sample content.
    await db.delete(sampleResources).where(and(eq(sampleResources.workspaceId, auth.workspace.id), eq(sampleResources.resourceType, 'workflow_pin'), eq(sampleResources.resourceId, workflowId)));
    if (gone.length) await this.audit.log(auth, 'workflow.unpin', { type: 'workflow', id: workflowId });
    return this.list(auth);
  }
}

/** People in their first two weeks start in the Essentials navigation until they choose. */
const ESSENTIALS_DEFAULT_MS = 14 * 86_400_000;

/** Phase 13 — A1: per-person UI preferences kept on the server (the navigation mode), so they follow the person. */
@Controller('ui-preferences')
export class UiPreferencesController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async get(@Auth() auth: AuthContext): Promise<UiPreferencesDTO> {
    const [row] = await getDb().select().from(userUiPreferences).where(eq(userUiPreferences.userId, auth.user.id)).limit(1);
    if (row?.navMode && (NAV_MODES as readonly string[]).includes(row.navMode)) return { navMode: row.navMode, chosen: true };
    const fresh = auth.role !== 'guest' && Date.now() - auth.user.createdAt.getTime() < ESSENTIALS_DEFAULT_MS;
    return { navMode: fresh ? 'essentials' : 'full', chosen: false };
  }

  @Put()
  @AllowViewer()
  async put(@Auth() auth: AuthContext, @ZBody(UiPreferencesSchema) body: z.infer<typeof UiPreferencesSchema>): Promise<UiPreferencesDTO> {
    const navMode: NavMode = body.navMode;
    await getDb().insert(userUiPreferences).values({ userId: auth.user.id, navMode, updatedAt: new Date() })
      .onConflictDoUpdate({ target: userUiPreferences.userId, set: { navMode, updatedAt: new Date() } });
    await this.audit.log(auth, 'ui.preferences_update', { type: 'user', id: auth.user.id }, { navMode });
    return { navMode, chosen: true };
  }
}
