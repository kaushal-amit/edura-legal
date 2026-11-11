import { Module } from '@nestjs/common';
import { AgentsExportController } from './agents-export.controller.js';
import { ExperienceController } from './experience.controller.js';
import { FeaturesController } from './features.controller.js';
import { NotificationHubController } from './hub.controller.js';
import { SpaceTemplatesController, SpacesP7Controller } from './spaces-p7.controller.js';

// Phase 7 — agent G: feature controls, branding + notice, notifications hub, space templates / preview / org access, agents export.
@Module({
  controllers: [
    FeaturesController, ExperienceController, NotificationHubController, SpaceTemplatesController, SpacesP7Controller, AgentsExportController,
  ],
})
export class AdminP7Module {}
