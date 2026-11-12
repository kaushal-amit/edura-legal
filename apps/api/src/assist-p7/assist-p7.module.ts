import { Module } from '@nestjs/common';
import { ChronologiesModule } from '../chronologies/chronologies.module.js';
import { AgentBuilderModule } from '../agent-builder/agent-builder.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { AssistP7Controller } from './assist-p7.controller.js';
import { DraftsController } from './drafts.controller.js';
import { GlobalSearchController } from './search.controller.js';
import { TranslateController } from './translate.controller.js';

// Phase 7 — A (Assist upgrades): global search, writing styles, saved source filters, model picker settings,
// help articles, translate and the drafts workspace. Search reuses the exported access services of the
// contracts, documents and agent-builder modules so results follow each module's own visibility rules.
@Module({
  imports: [ChronologiesModule, ContractsModule, DocumentsModule, AgentBuilderModule],
  controllers: [GlobalSearchController, AssistP7Controller, TranslateController, DraftsController],
})
export class AssistP7Module {}
