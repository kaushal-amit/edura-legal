import { Module } from '@nestjs/common';
import { ContractReviewP7Controller } from './contract-review-p7.controller.js';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';
import { PlaybookBuilderController } from './playbook-builder.controller.js';
import { PlaybookP7Controller } from './playbook-p7.controller.js';
import { PlaybooksController } from './playbooks.controller.js';
import { PortfolioController } from './portfolio.controller.js';
import { PrecedentController } from './precedent.controller.js';
import { PrecedentService } from './precedent.service.js';

// Phase 2 — Contracts agent: playbooks, contracts (intake, review, findings, versions, redline export), obligations.
// Phase 4 — Precedent bank: benchmarks, playbook recommendations and the portfolio. The portfolio controller is
// listed before ContractsController so its static route wins over `contracts/:id`.
// Phase 7 — D: structured rules, roles and the admin list; review parameters, modes, follow-ups and the memo;
// the playbook builder conversation.
@Module({
  controllers: [
    PortfolioController, PrecedentController, PlaybooksController, ContractsController,
    PlaybookP7Controller, ContractReviewP7Controller, PlaybookBuilderController,
  ],
  providers: [ContractsService, PrecedentService],
  exports: [ContractsService],
})
export class ContractsModule {}
