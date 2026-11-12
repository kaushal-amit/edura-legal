import { Module } from '@nestjs/common';
import { WebhooksModule } from '../webhooks/webhooks.module.js';
import { ApiKeyGuard } from './api-key.guard.js';
import { V1AccountController, V1DocsController, V1FallbackController } from './v1-account.controller.js';
import { V1AssistController } from './v1-assist.controller.js';
import { V1DocumentsController, V1EventsController, V1IntakeController } from './v1-data.controller.js';
import { V1FilesController } from './v1-files.controller.js';
import { V1ContractsController, V1GridsController } from './v1-review.controller.js';
import { V1AgentsController, V1ResearchController } from './v1-runs.controller.js';
import { Internal } from './v1.common.js';
import { V1GridsP8Controller, V1RunsP8Controller, V1UsageController } from './v1-p8.controller.js'; // Phase 8 — M
import { CostService } from '../p8-m/cost.service.js'; // Phase 8 — M
import { V1BillingController } from '../billing/v1-billing.controller.js'; // Phase 11 — B1
import { V1AuditController, V1ClientMattersController, V1IntakeP11Controller, V1VaultP11Controller } from './v1-p11.controller.js'; // Phase 11 — B3

// Phase 6 — the public API (/api/v1, API-key authenticated) plus the Settings endpoints (WebhooksModule).
// Register this module in AppModule; it must come after the modules whose controllers it calls (it resolves them
// lazily through ModuleRef, so import order only matters for route registration: the v1 fallback route is last).
@Module({
  imports: [WebhooksModule],
  controllers: [
    V1DocsController, V1AccountController, V1FilesController, V1AssistController, V1GridsController, V1ContractsController,
    V1IntakeController, V1ResearchController, V1AgentsController, V1DocumentsController, V1EventsController,
    V1GridsP8Controller, V1RunsP8Controller, V1UsageController, // Phase 8 — M
    V1BillingController, // Phase 11 — B1
    V1VaultP11Controller, V1ClientMattersController, V1AuditController, V1IntakeP11Controller, // Phase 11 — B3
    V1FallbackController, // keep last
  ],
  providers: [ApiKeyGuard, Internal, CostService],
})
export class PublicApiModule {}
