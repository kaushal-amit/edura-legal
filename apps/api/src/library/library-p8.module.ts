import { Module } from '@nestjs/common';
import { AgentBuilderModule } from '../agent-builder/agent-builder.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { LibraryP8Controller } from './library-p8.controller.js';

// Phase 8 — G (G15): unified Library (All view, practice-area tags, templates). Register in AppModule imports.
// Register it BEFORE the module holding LibraryController is fine either way: routes do not overlap
// (GET /library/all, PATCH /library/:id, PUT /library/tags/:kind/:id, /library/templates…).
@Module({ imports: [AgentBuilderModule, ContractsModule], controllers: [LibraryP8Controller] })
export class LibraryP8Module {}
