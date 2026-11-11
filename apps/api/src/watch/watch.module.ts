import { Module } from '@nestjs/common';
import { WatchController } from './watch.controller.js';
import { WatchService } from './watch.service.js';

// Phase 2 — Watch (horizon scanning): feeds, profiles, matched items. Seeds the built-in feeds on boot.
@Module({ controllers: [WatchController], providers: [WatchService] })
export class WatchModule {}
