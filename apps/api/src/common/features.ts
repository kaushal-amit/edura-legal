import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FEATURE_DEFINITIONS, type FeatureKey } from '@edura/shared';
import { featureLockedException, planFeatureLocked } from '../billing/enforce.js'; // Phase 11 — B1
import { ai } from './lazy.js';
import type { AuthContext, AuthedRequest } from './types.js';

// Phase 7 — G1. Server-side gate for opt-in features.
//   await assertFeature(auth, 'translate');            // inside a handler
//   @Feature('table_actions') @Post(...)               // or as a decorator on a route / controller

export const FEATURE_DISABLED_MESSAGE = 'This feature is not enabled for your workspace';

export const isFeatureOn = (auth: Pick<AuthContext, 'workspace' | 'user'>, key: FeatureKey): Promise<boolean> =>
  ai().featureEnabled(auth.workspace.id, auth.user.id, key);

/** 403 when the feature is off for this user (the web app hides the entry points via useFeature). */
export async function assertFeature(auth: Pick<AuthContext, 'workspace' | 'user'>, key: FeatureKey): Promise<void> {
  if (await isFeatureOn(auth, key)) return;
  // Phase 11 — B1: off because the plan does not include it → 402 with an upgrade suggestion (the web shows a prompt).
  if (await planFeatureLocked(auth.workspace.id, key)) throw await featureLockedException(auth.workspace.id, key, FEATURE_DEFINITIONS[key].label);
  throw new ForbiddenException(FEATURE_DISABLED_MESSAGE);
}

const FEATURE_META = 'edura:feature';

@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const key = this.reflector.getAllAndOverride<FeatureKey | undefined>(FEATURE_META, [ctx.getHandler(), ctx.getClass()]);
    if (!key) return true;
    const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
    if (!auth) return true; // public routes are not feature-gated
    await assertFeature(auth, key);
    return true;
  }
}

/** Route or controller decorator: 403 unless the feature is on for the caller. */
export const Feature = (key: FeatureKey) => applyDecorators(SetMetadata(FEATURE_META, key), UseGuards(FeatureGuard));
