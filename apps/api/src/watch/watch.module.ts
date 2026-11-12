import { Module } from '@nestjs/common';
import { OrgContextP8Module } from '../orgcontext-p8/orgcontext-p8.module.js'; // Phase 8 - H
import { WatchController } from './watch.controller.js';
import { WatchP8Controller } from './watch-p8.controller.js'; // Phase 8 - H
import { WatchService } from './watch.service.js';

// Phase 2 — Watch (horizon scanning): feeds, profiles, matched items. Seeds the built-in feeds on boot.
@Module({ imports: [OrgContextP8Module], controllers: [WatchController, WatchP8Controller], providers: [WatchService] })
export class WatchModule {}
