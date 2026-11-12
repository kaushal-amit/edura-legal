import { Module } from '@nestjs/common';
import { AgentBuilderModule } from '../agent-builder/agent-builder.module.js';
import { DmsAgentController } from './dms-agent.controller.js';
import { DomainPrefsController } from './domains.controller.js';
import { VaultOrganiseController } from './organise.controller.js';
import { AssistSuggestController } from './suggest.controller.js';

// Phase 8 — G: Assist typing suggestions, web domain preferences, agentic DMS search (review / import) and the Vault
// organise agent. Register in AppModule imports.
@Module({
  imports: [AgentBuilderModule],
  controllers: [AssistSuggestController, DmsAgentController, DomainPrefsController, VaultOrganiseController],
})
export class AssistP8Module {}
