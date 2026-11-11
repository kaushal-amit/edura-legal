import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from, switchMap } from 'rxjs';
import { AccessService } from '../common/access.service.js';
import type { AuthedRequest } from '../common/types.js';
import { isRestrictedViewer } from './controls.js';

const REDACTED = '';

/**
 * Phase 7 — C3: "view-only users cannot see grid prompts". A project can restrict its view-only users; this
 * interceptor (global, registered by VaultP7Module) strips column prompts (and grid-level instructions) from every
 * response that carries grid columns, for such users. Enforced on the server, so the prompts never leave the API.
 */
@Injectable()
export class GridPromptRedactionInterceptor implements NestInterceptor {
  constructor(private readonly access: AccessService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    // Only JSON routes about grids / projects can carry grid columns; skip everything else cheaply.
    if (ctx.getType() !== 'http' || !req.auth || !/\/(grids|projects|public|v1)\b/.test(req.path ?? req.url ?? '')) return next.handle();
    const auth = req.auth;
    return next.handle().pipe(switchMap((body) => from(this.redact(auth, body))));
  }

  private async redact(auth: NonNullable<AuthedRequest['auth']>, body: unknown): Promise<unknown> {
    if (!body || typeof body !== 'object') return body;
    const items = Array.isArray(body) ? body : [body];
    const cache = new Map<string, boolean>();
    const restricted = async (projectId: string): Promise<boolean> => {
      const hit = cache.get(projectId);
      if (hit !== undefined) return hit;
      let r = false;
      try {
        const { permission } = await this.access.project(auth, projectId, 'view');
        r = await isRestrictedViewer(projectId, permission);
      } catch {
        // No project access (grid shared on its own): treat as view-only.
        r = await isRestrictedViewer(projectId, 'view');
      }
      cache.set(projectId, r);
      return r;
    };
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      const g = it as { projectId?: unknown; columns?: unknown; instructions?: unknown; tableInstructions?: unknown };
      if (typeof g.projectId !== 'string' || !Array.isArray(g.columns)) continue;
      if (!(await restricted(g.projectId))) continue;
      for (const c of g.columns as Array<Record<string, unknown>>) if (c && typeof c === 'object' && 'prompt' in c) c.prompt = REDACTED;
      if (typeof g.instructions === 'string') g.instructions = REDACTED;
      if (typeof g.tableInstructions === 'string') g.tableInstructions = REDACTED;
    }
    return body;
  }
}
