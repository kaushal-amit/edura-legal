import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { ScimController } from './scim.controller.js';
import { ScimBearerGuard } from './scim.guard.js';
import { ScimBodyMiddleware } from './scim.http.js';
import { ScimTokensController } from './scim-tokens.controller.js';

// Phase 2 — Identity agent (SCIM 2.0): /scim/v2 (bearer token) and /scim/tokens (admin).
@Module({ controllers: [ScimController, ScimTokensController], providers: [ScimBearerGuard] })
export class ScimModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ScimBodyMiddleware).forRoutes(ScimController);
  }
}
