import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';

// Phase 6 — Collaborative editor (agent E): documents, sharing, collaboration tickets, snapshots, comments,
// Word import / export and AI actions. DocumentsService (access rules) is exported for the public API.
@Module({ controllers: [DocumentsController], providers: [DocumentsService], exports: [DocumentsService] })
export class DocumentsModule {}
