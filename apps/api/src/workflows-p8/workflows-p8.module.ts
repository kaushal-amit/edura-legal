import { Module } from '@nestjs/common';
import { AgentBuilderModule } from '../agent-builder/agent-builder.module.js';
import { WorkflowsP8Controller } from './workflows-p8.controller.js';

// Phase 8 — F: conversational edit / improve proposals for custom agents and workflows, run-time skips of optional
// steps, and the connector tools a workflow connector step can use.
@Module({ imports: [AgentBuilderModule], controllers: [WorkflowsP8Controller] })
export class WorkflowsP8Module {}
