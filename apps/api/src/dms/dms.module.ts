import { Module } from '@nestjs/common';
import { DmsLiveController } from './dms-live.controller.js';
import { DmsController } from './dms.controller.js';

// Phase 4 — DMS sync (agent X): OAuth connections, folder browsing, folder → Vault project syncs.
// Phase 5 — live sync (agent L): change notifications, watch status, live search and import for Assist.
@Module({ controllers: [DmsController, DmsLiveController], providers: [] })
export class DmsModule {}
