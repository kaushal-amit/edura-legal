import { Module } from '@nestjs/common';
import { ChronologiesController } from './chronologies.controller.js';
import { ChronologiesService } from './chronologies.service.js';

// Phase 3 — Facts & Chronologies agent: chronologies, sources, facts, entities, issues, inconsistencies, exports, drafts.
@Module({ controllers: [ChronologiesController], providers: [ChronologiesService], exports: [ChronologiesService] })
export class ChronologiesModule {}
