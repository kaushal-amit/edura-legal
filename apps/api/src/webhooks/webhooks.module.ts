import { Module } from '@nestjs/common';
import { ApiKeysController } from './api-keys.controller.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

// Phase 6 — Settings-side endpoints for the public API: /api/api-keys and /api/webhooks (session-authenticated).
@Module({ controllers: [ApiKeysController, WebhooksController], providers: [WebhooksService], exports: [WebhooksService] })
export class WebhooksModule {}
