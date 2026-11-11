import { Module } from '@nestjs/common';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';
import { PlaybooksController } from './playbooks.controller.js';
import { PortfolioController } from './portfolio.controller.js';
import { PrecedentController } from './precedent.controller.js';
import { PrecedentService } from './precedent.service.js';

// Phase 2 — Contracts agent: playbooks, contracts (intake, review, findings, versions, redline export), obligations.
// Phase 4 — Precedent bank: benchmarks, playbook recommendations and the portfolio. The portfolio controller is
// listed before ContractsController so its static route wins over `contracts/:id`.
@Module({
  controllers: [PortfolioController, PrecedentController, PlaybooksController, ContractsController],
  providers: [ContractsService, PrecedentService],
  exports: [ContractsService],
})
export class ContractsModule {}
