import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { ContractBenchmarksDTO, PlaybookRecommendationDTO } from '@edura/shared';
import { Auth, type AuthContext } from '../common/types.js';
import { PrecedentService } from './precedent.service.js';

// Phase 4 — Precedent bank: benchmarks per finding and playbook recommendations (accept or dismiss; never automatic).
@Controller()
export class PrecedentController {
  constructor(private readonly precedent: PrecedentService) {}

  /** Benchmarks for each reviewed finding of the contract: counts of executed deals, examples and a distribution. */
  @Get('contracts/:id/benchmarks')
  async benchmarks(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ContractBenchmarksDTO> {
    return this.precedent.benchmarks(auth, id);
  }

  /** Open suggestions for playbooks the caller can edit (owner or admin). Accept and dismiss need the same rights. */
  @Get('playbook-recommendations')
  async list(@Auth() auth: AuthContext, @Query('playbookId') playbookId?: string, @Query('status') status?: string): Promise<PlaybookRecommendationDTO[]> {
    return this.precedent.recommendations(auth, { playbookId, status });
  }

  /** Accept: the rule's standard becomes the proposal (or the proposal is added as a fallback). The playbook is edited. */
  @Post('playbook-recommendations/:id/accept')
  @HttpCode(200)
  async accept(@Auth() auth: AuthContext, @Param('id') id: string): Promise<PlaybookRecommendationDTO> {
    return this.precedent.decide(auth, id, 'accept');
  }

  /** Dismiss: the proposal is closed and not proposed again. */
  @Post('playbook-recommendations/:id/dismiss')
  @HttpCode(200)
  async dismiss(@Auth() auth: AuthContext, @Param('id') id: string): Promise<PlaybookRecommendationDTO> {
    return this.precedent.decide(auth, id, 'dismiss');
  }
}
