import { Module } from '@nestjs/common';
import { CitatorController } from './citator.controller.js';
import { CitatorService } from './citator.service.js';

// Phase 4 — Research & citator agent: cite checks on text, Vault files, Assist messages and research reports.
@Module({ controllers: [CitatorController], providers: [CitatorService], exports: [CitatorService] })
export class CitatorModule {}
