import { Module } from '@nestjs/common';
import { MattersService } from '../matters/matters.service.js';
import { ChannelsController } from './channels.controller.js';
import { EmailInboundController } from './email-inbound.controller.js';
import { EmailInboundService } from './email-inbound.service.js';

// Phase 4 — Channels (agent X): email inboxes and the inbound webhook, the outbound log.
@Module({ controllers: [ChannelsController, EmailInboundController], providers: [EmailInboundService, MattersService] })
export class ChannelsModule {}
