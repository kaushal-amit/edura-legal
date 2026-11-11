import { Module } from '@nestjs/common';
import { ScansController } from './scans.controller.js';

// Phase 3 — Mobile scan: photographed pages become a searchable PDF (see docs/04-phase3-contracts.md).
@Module({ controllers: [ScansController], providers: [] })
export class ScansModule {}
