import { Module } from '@nestjs/common';
import { AgentBuilderController } from './agent-builder.controller.js';
import { AgentBuilderService } from './agent-builder.service.js';

// Phase 4 — Agent Builder (agent B): custom agents, versions, sharing, publishing approvals, runs, suggestions.
@Module({ controllers: [AgentBuilderController], providers: [AgentBuilderService], exports: [AgentBuilderService] })
export class AgentBuilderModule {}
