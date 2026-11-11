import { Module } from '@nestjs/common';
import { GraphController } from './graph.controller.js';
import { GraphService } from './graph.service.js';

// Phase 5 — Knowledge graph agent: search, node pages (neighbours, timeline, flags), precedent flags for
// cited authorities, ingestion requests and manual links.
@Module({ controllers: [GraphController], providers: [GraphService], exports: [GraphService] })
export class GraphModule {}
