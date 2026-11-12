import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { AuthedRequest } from '../common/types.js';

interface ExportContext { workspaceId: string; userId: string }

/** The same store @edura/ai reads (office-p8/prefs.ts), shared through a global symbol so the AI stack can stay lazy. */
const KEY = Symbol.for('edura.exportContext');
function store(): AsyncLocalStorage<ExportContext> {
  const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<ExportContext> | undefined>;
  return (g[KEY] ??= new AsyncLocalStorage<ExportContext>());
}

/**
 * Phase 8 — F: runs every authenticated request with the caller's workspace and user in an async context, so every
 * .docx export (Assist answers and drafts, agent outputs, research reports, chronologies, translations, memos) uses
 * the caller's saved export formatting and Word template without each controller passing them.
 * Registered globally (APP_INTERCEPTOR) by OfficeP8Module.
 */
@Injectable()
export class ExportContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const auth = context.switchToHttp().getRequest<AuthedRequest>().auth;
    if (!auth?.workspace?.id || !auth.user?.id) return next.handle();
    const ctx = { workspaceId: auth.workspace.id, userId: auth.user.id };
    return new Observable((sub) => store().run(ctx, () => next.handle().subscribe(sub)));
  }
}
