import { Module } from '@nestjs/common';
import { MailController } from './mail.controller.js';

// Phase 5 — Mailboxes (agent L): Gmail / Outlook connections, threads, summaries, filing, push webhooks.
@Module({ controllers: [MailController], providers: [] })
export class MailModule {}
