import { Controller, Get } from '@nestjs/common';
import type { PortfolioDTO } from '@edura/shared';
import { Auth, type AuthContext } from '../common/types.js';
import { PrecedentService } from './precedent.service.js';

// Phase 4 — Contracts portfolio. Registered before ContractsController so `contracts/portfolio` is not read as an id.
@Controller('contracts')
export class PortfolioController {
  constructor(private readonly precedent: PrecedentService) {}

  /** Risk by severity and counterparty, most-negotiated clauses, review volume and turnaround, term drift, renewals. */
  @Get('portfolio')
  async portfolio(@Auth() auth: AuthContext): Promise<PortfolioDTO> {
    return this.precedent.portfolio(auth);
  }
}
