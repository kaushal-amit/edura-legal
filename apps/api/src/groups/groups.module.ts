import { Module } from '@nestjs/common';
import { GroupsController } from './groups.controller.js';
import { WallsController } from './walls.controller.js';

// Phase 2 — owned by the Spaces agent (groups + ethical walls).
@Module({ controllers: [GroupsController, WallsController], providers: [] })
export class GroupsModule {}
