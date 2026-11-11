import { Module } from '@nestjs/common';
import { MattersController } from './matters.controller.js';
import { MattersService } from './matters.service.js';
import { MatterTemplatesSeeder } from './system-templates.js';
import { TasksController } from './tasks.controller.js';

// Phase 2 — owned by the Matters agent: matters, phases, tasks, templates, my-tasks.
@Module({ controllers: [MattersController, TasksController], providers: [MattersService, MatterTemplatesSeeder] })
export class MattersModule {}
