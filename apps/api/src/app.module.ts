import { Module } from '@nestjs/common';
import { AdminController } from './admin/admin.controller.js';
import { AgentsController } from './agents/agents.controller.js';
import { AssistController } from './assist/assist.controller.js';
import { AuthController } from './auth/auth.controller.js';
import { AddinAuthController } from './auth/addin-auth.controller.js';
import { CommonModule } from './common/common.module.js';
import { FilesController } from './files/files.controller.js';
import { GridsController } from './grids/grids.controller.js';
import { HealthController } from './health/health.controller.js';
import { LibraryController } from './library/library.controller.js';
import { MemoriesController } from './memories/memories.controller.js';
import { ProjectsController } from './projects/projects.controller.js';
import { SourcesController } from './sources/sources.controller.js';
import { ThreadsController } from './threads/threads.controller.js';
import { WorkflowsController } from './workflows/workflows.controller.js';
// Phase 2
import { SpacesModule } from './spaces/spaces.module.js';
import { GroupsModule } from './groups/groups.module.js';
import { MattersModule } from './matters/matters.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ContractsModule } from './contracts/contracts.module.js';
import { WatchModule } from './watch/watch.module.js';
import { InsightsModule } from './insights/insights.module.js';
import { ConnectorsModule } from './connectors/connectors.module.js';
import { SchedulesModule } from './schedules/schedules.module.js';
import { SsoModule } from './sso/sso.module.js';
import { ScimModule } from './scim/scim.module.js';
import { ChronologiesModule } from './chronologies/chronologies.module.js';
import { IntakeModule } from './intake/intake.module.js';
import { AddinModule } from './addin/addin.module.js';
import { ScansModule } from './scans/scans.module.js';
import { ResearchModule } from './research/research.module.js';
import { CitatorModule } from './citator/citator.module.js';
import { AgentBuilderModule } from './agent-builder/agent-builder.module.js';
import { ChannelsModule } from './channels/channels.module.js';
import { DmsModule } from './dms/dms.module.js';
import { SlackModule } from './slack/slack.module.js';
import { GraphModule } from './graph/graph.module.js';
import { EvalsModule } from './evals/evals.module.js';
import { TeamsModule } from './teams/teams.module.js';
import { MailModule } from './mail/mail.module.js';
import { SecurityModule } from './security/security.module.js';
import { ObservabilityHealthModule } from './health/observability-health.module.js';
import { PublicApiModule } from './public-api/public-api.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { AdminP7Module } from './admin-p7/admin-p7.module.js';
import { VaultP7Module } from './vault-p7/vault-p7.module.js';
import { FilesP7Module } from './files-p7/files-p7.module.js';
import { GridsP7Module } from './grids/grids-p7.module.js';
import { AssistP7Module } from './assist-p7/assist-p7.module.js';
import { P8MModule } from './p8-m/p8-m.module.js';
import { GridsP8Module } from './grids/grids-p8.module.js';
import { AssistP8Module } from './assist-p8/assist-p8.module.js';
import { LibraryP8Module } from './library/library-p8.module.js';
import { OfficeP8Module } from './office-p8/office-p8.module.js';
import { WorkflowsP8Module } from './workflows-p8/workflows-p8.module.js';
import { McpServerModule } from './mcp-server/mcp-server.module.js'; // Phase 11 — B2
import { BillingModule } from './billing/billing.module.js'; // Phase 11 — B1
import { SiteP11Module } from './site-p11/site.module.js'; // Phase 11 — B4
import { PreviewP11Module } from './preview-p11/preview-p11.module.js'; // Phase 11 — B3
import { GuardrailsP11Module } from './guardrails-p11/guardrails-p11.module.js'; // Phase 11 — B5
import { ActivationP13Module } from './activation-p13/activation-p13.module.js'; // Phase 13 — A1
import { ValueP13Module } from './value-p13/value-p13.module.js'; // Phase 13 — V
import { AskLegalModule } from './ask-legal/ask-legal.module.js'; // Phase 13 — L1
import { MatterHubP14Module } from './matter-hub-p14/matter-hub-p14.module.js'; // Phase 14 — M
import { PartyP14Module } from './party-p14/party-p14.module.js'; // Phase 14 — P1
import { CaseLawP14Module } from './caselaw-p14/caselaw-p14.module.js'; // Phase 14 — P3

@Module({ controllers: [AuthController, AddinAuthController] })
export class AuthModule {}
@Module({ controllers: [ThreadsController] })
export class ThreadsModule {}
@Module({ controllers: [AssistController] })
export class AssistModule {}
@Module({ controllers: [ProjectsController] })
export class ProjectsModule {}
@Module({ controllers: [FilesController] })
export class FilesModule {}
@Module({ controllers: [GridsController] })
export class GridsModule {}
@Module({ controllers: [WorkflowsController] })
export class WorkflowsModule {}
@Module({ controllers: [AgentsController] })
export class AgentsModule {}
@Module({ controllers: [SourcesController] })
export class SourcesModule {}
@Module({ controllers: [LibraryController] })
export class LibraryModule {}
@Module({ controllers: [MemoriesController] })
export class MemoriesModule {}
@Module({ controllers: [AdminController] })
export class AdminModule {}
@Module({ controllers: [HealthController] })
export class HealthModule {}

@Module({
  imports: [
    CommonModule, AuthModule, ThreadsModule, AssistModule, ProjectsModule, FilesModule, GridsModule,
    WorkflowsModule, AgentsModule, SourcesModule, LibraryModule, MemoriesModule, AdminModule, HealthModule,
    SpacesModule, GroupsModule, MattersModule, NotificationsModule, ContractsModule, WatchModule, InsightsModule, ConnectorsModule, SchedulesModule, SsoModule, ScimModule,
    ChronologiesModule, IntakeModule, AddinModule, ScansModule,
    ResearchModule, CitatorModule, AgentBuilderModule, ChannelsModule, DmsModule, SlackModule,
    GraphModule, EvalsModule, TeamsModule, MailModule, SecurityModule, ObservabilityHealthModule, PublicApiModule,
    DocumentsModule, AdminP7Module, VaultP7Module, FilesP7Module, GridsP7Module, AssistP7Module, P8MModule, GridsP8Module, AssistP8Module, LibraryP8Module, OfficeP8Module, WorkflowsP8Module,
    McpServerModule, // Phase 11 — B2 (hosted MCP server)
    BillingModule, // Phase 11 — B1 (plans and billing)
    SiteP11Module, // Phase 11 — B4 (status, academy progress)
    PreviewP11Module, // Phase 11 — B3 (preview features, AI services, support, insights extras)
    GuardrailsP11Module, // Phase 11 — B5 (agent guardrails, simulation, regional deployments)
    ActivationP13Module, // Phase 13 — A1 (setup checklist, starter packs, workflow pins)
    ValueP13Module, // Phase 13 — V (answer feedback, value realisation, adoption analytics)
    AskLegalModule, // Phase 13 — L1 (Ask Legal business self-service, requester seats)
    MatterHubP14Module, // Phase 14 — M (matter hub, one Drafts list, client-email mode)
    PartyP14Module, // Phase 14 — P1 ("We act for" party context)
    CaseLawP14Module, // Phase 14 — P3 (case-law connection, grid risk flags)
  ],
})
export class AppModule {}
