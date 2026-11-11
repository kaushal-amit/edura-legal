import { Module } from '@nestjs/common';
import { SchedulesController } from './schedules.controller.js';

// Phase 2 — scheduled agents (owned by the Connectors agent). The worker's handlers/schedules.ts tick() fires them.
@Module({ controllers: [SchedulesController], providers: [] })
export class SchedulesModule {}
