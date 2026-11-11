import { Module } from '@nestjs/common';
import { DmsController } from './dms.controller.js';

// Phase 4 — DMS sync (agent X): OAuth connections, folder browsing, folder → Vault project syncs.
@Module({ controllers: [DmsController], providers: [] })
export class DmsModule {}
