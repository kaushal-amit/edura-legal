import { Module } from '@nestjs/common';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';
import { PlaybooksController } from './playbooks.controller.js';

// Phase 2 — Contracts agent: playbooks, contracts (intake, review, findings, versions, redline export), obligations.
@Module({ controllers: [PlaybooksController, ContractsController], providers: [ContractsService] })
export class ContractsModule {}
