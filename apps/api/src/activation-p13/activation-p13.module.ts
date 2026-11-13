import { Module } from '@nestjs/common';
import { ActivationController, UiPreferencesController, WorkflowPinsController } from './activation.controller.js';
import { InviteLinksAdminController, InviteLinksController } from './invite-links.js';
import { ActivationService } from './activation.service.js';
import { StarterPacksService } from './starter-packs.service.js';

/** Phase 13 — A1: guided activation (setup checklist, first-run question, starter packs, workflow pins, invite links, navigation mode). Academy progress is in site-p11. */
@Module({
  controllers: [ActivationController, WorkflowPinsController, UiPreferencesController, InviteLinksAdminController, InviteLinksController],
  providers: [ActivationService, StarterPacksService],
})
export class ActivationP13Module {}
