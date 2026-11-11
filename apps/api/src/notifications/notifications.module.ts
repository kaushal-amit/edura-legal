import { Module } from '@nestjs/common';
import { MattersService } from '../matters/matters.service.js';
import { CommentAccess, CommentsController } from './comments.controller.js';
import { NotificationsController } from './notifications.controller.js';

// Phase 2 — owned by the Matters agent: notifications (+ SSE) and comments on tasks, matters, contracts, findings, spaces.
@Module({ controllers: [NotificationsController, CommentsController], providers: [MattersService, CommentAccess] })
export class NotificationsModule {}
