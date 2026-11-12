import { Module } from '@nestjs/common';
import { AgentBuilderModule } from '../agent-builder/agent-builder.module.js';
import { GuardrailsController } from './guardrails.controller.js';
import { RegionsController } from './regions.controller.js';
import { SimulationController } from './simulation.controller.js';
import { GuardrailTargets } from './targets.js';

// Phase 11 — B5: agent guardrails, agent simulation (sandboxed test sets) and regional deployments.
@Module({
  imports: [AgentBuilderModule],
  controllers: [GuardrailsController, SimulationController, RegionsController],
  providers: [GuardrailTargets],
})
export class GuardrailsP11Module {}
