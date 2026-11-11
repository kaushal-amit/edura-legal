import { Module } from '@nestjs/common';
import { InsightsController } from './insights.controller.js';

// Phase 2 — Insights (adoption analytics). Admin only.
@Module({ controllers: [InsightsController], providers: [] })
export class InsightsModule {}
