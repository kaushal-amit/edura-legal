import { Module } from '@nestjs/common';
import { ChronologiesController } from './chronologies.controller.js';
import { ChronologiesService } from './chronologies.service.js';
import { MatterFactsController } from './matter-facts.controller.js'; // Phase 8 - H

// Phase 3 — Facts & Chronologies agent: chronologies, sources, facts, entities, issues, inconsistencies, exports, drafts.
@Module({ controllers: [ChronologiesController, MatterFactsController], providers: [ChronologiesService], exports: [ChronologiesService] })
export class ChronologiesModule {}
