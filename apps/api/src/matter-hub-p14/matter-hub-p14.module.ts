import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ChronologiesModule } from '../chronologies/chronologies.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { MattersService } from '../matters/matters.service.js';
import { MatterAutoLinkInterceptor } from './auto-link.interceptor.js';
import { ClientEmailController } from './client-email.controller.js';
import { ContentService } from './content.service.js';
import { DraftsHubController } from './drafts-hub.controller.js';
import { HubItemsService } from './items.service.js';
import { MatterLinksService } from './links.service.js';
import { MatterHubController } from './matter-hub.controller.js';

// Phase 14 — M: the matter as hub (links, overview, timeline, auto-link on create), one Drafts list, client-email mode.
@Module({
  imports: [ContractsModule, ChronologiesModule, DocumentsModule],
  controllers: [MatterHubController, DraftsHubController, ClientEmailController],
  providers: [
    MattersService, HubItemsService, MatterLinksService, ContentService,
    { provide: APP_INTERCEPTOR, useClass: MatterAutoLinkInterceptor },
  ],
})
export class MatterHubP14Module {}
