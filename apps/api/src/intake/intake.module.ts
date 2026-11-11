import { Module } from '@nestjs/common';
import { IntakeAdminController } from './intake-admin.controller.js';
import { IntakeController } from './intake.controller.js';
import { IntakePublicController } from './intake-public.controller.js';

// Phase 3 — Intake: the team queue and requests, admin setup (portal, types, rules), and the public portal.
@Module({ controllers: [IntakeController, IntakeAdminController, IntakePublicController] })
export class IntakeModule {}
