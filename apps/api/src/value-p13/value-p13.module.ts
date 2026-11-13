import { Module } from '@nestjs/common';
import { ContractsModule } from '../contracts/contracts.module.js';
import { ResearchModule } from '../research/research.module.js';
import { FeedbackController } from './feedback.controller.js';
import { ValueInsightsController } from './value.controller.js';

// Phase 13 — V: answer feedback, value realisation and adoption analytics.
@Module({ imports: [ContractsModule, ResearchModule], controllers: [FeedbackController, ValueInsightsController] })
export class ValueP13Module {}
