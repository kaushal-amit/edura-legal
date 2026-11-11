import { Module } from '@nestjs/common';
import { SlackController } from './slack.controller.js';

// Phase 4 — Slack (agent X): installation settings and the Events API endpoint.
@Module({ controllers: [SlackController], providers: [] })
export class SlackModule {}
