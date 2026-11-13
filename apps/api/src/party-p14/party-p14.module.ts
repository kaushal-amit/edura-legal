import { Module } from '@nestjs/common';
import { ContractsModule } from '../contracts/contracts.module.js';
import { PartyController } from './party.controller.js';

// Phase 14 — P1: "We act for" party context on matters, contracts, threads and the workspace default.
@Module({ imports: [ContractsModule], controllers: [PartyController] })
export class PartyP14Module {}
