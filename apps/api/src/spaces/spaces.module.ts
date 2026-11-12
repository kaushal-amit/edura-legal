import { Module } from '@nestjs/common';
import { SharingController } from '../sharing-p8/sharing.controller.js';
import { SpacesP8Controller } from './spaces-p8.controller.js';
import { SpacesController } from './spaces.controller.js';

// Phase 2 — owned by the Spaces agent.
// Phase 8 — P: space analytics and SCIM guest groups (SpacesP8Controller), and the principal-based sharing API
// (SharingController, /sharing/*) — registered here so AppModule does not change.
@Module({ controllers: [SpacesController, SpacesP8Controller, SharingController], providers: [] })
export class SpacesModule {}
