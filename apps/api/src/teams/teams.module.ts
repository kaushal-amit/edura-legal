import { Module } from '@nestjs/common';
import { TeamsController } from './teams.controller.js';

// Phase 5 — Microsoft Teams bot (agent L): installation, app manifest, Bot Framework messaging endpoint.
@Module({ controllers: [TeamsController], providers: [] })
export class TeamsModule {}
