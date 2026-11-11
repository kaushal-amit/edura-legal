import { Module } from '@nestjs/common';
import { ConnectorsController } from './connectors.controller.js';

// Phase 2 — Connectors (MCP): admin registry, tool allow-list and confirmation settings.
@Module({ controllers: [ConnectorsController], providers: [] })
export class ConnectorsModule {}
