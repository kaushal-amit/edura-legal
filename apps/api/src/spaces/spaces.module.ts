import { Module } from '@nestjs/common';
import { SpacesController } from './spaces.controller.js';

// Phase 2 — owned by the Spaces agent.
@Module({ controllers: [SpacesController], providers: [] })
export class SpacesModule {}
