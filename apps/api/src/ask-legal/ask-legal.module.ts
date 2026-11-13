import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AskLegalAdminController } from './ask-legal-admin.controller.js';
import { AskLegalController } from './ask-legal.controller.js';
import { RequesterGuard } from './requester.guard.js';

// Phase 13 — L1: Ask Legal (business self-service). RequesterGuard is global (APP_GUARD, after the session guard in
// CommonModule): requester seats reach only Ask Legal, their session and notifications.
@Module({
  controllers: [AskLegalController, AskLegalAdminController],
  providers: [{ provide: APP_GUARD, useClass: RequesterGuard }],
})
export class AskLegalModule {}
