import { Module } from '@nestjs/common';
import { ResearchController } from './research.controller.js';
import { ResearchService } from './research.service.js';

// Phase 4 — Research & citator agent: research runs (plan → approve → run → cited report), export, open in Assist.
@Module({ controllers: [ResearchController], providers: [ResearchService], exports: [ResearchService] })
export class ResearchModule {}
