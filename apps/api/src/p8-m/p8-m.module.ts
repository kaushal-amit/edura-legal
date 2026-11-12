import { Module } from '@nestjs/common';
import { CostP8Controller, EmailP8Controller } from './email-cost.controllers.js';
import { CostService } from './cost.service.js';

// Phase 8 — M: email preferences/status, cost roll-ups. Register in AppModule (see the report).
@Module({ controllers: [EmailP8Controller, CostP8Controller], providers: [CostService], exports: [CostService] })
export class P8MModule {}
