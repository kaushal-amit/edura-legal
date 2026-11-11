import { Module } from '@nestjs/common';
import { EvalsController } from './evals.controller.js';

// Phase 5 — Quality & evals (agent Q): golden sets, eval runs, the judge, and the /quality dashboard API.
@Module({ controllers: [EvalsController], providers: [], exports: [] })
export class EvalsModule {}
