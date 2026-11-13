import { Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { mergeMap, type Observable } from 'rxjs';
import { MATTER_CONTEXT_HEADER, MATTER_LINKED_HEADER, type MatterLinkType } from '@edura/shared';
import type { AuthedRequest } from '../common/types.js';
import { MatterLinksService } from './links.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Create routes whose new item is linked to the matter named in the request header. */
const CREATE_ROUTES: Array<[RegExp, MatterLinkType]> = [
  [/^\/api\/threads\/?$/, 'thread'],
  [/^\/api\/threads\/[0-9a-f-]{36}\/drafts\/?$/i, 'draft'],
  [/^\/api\/grids\/?$/, 'grid'],
  [/^\/api\/documents(\/import)?\/?$/, 'document'],
  [/^\/api\/research\/?$/, 'research'],
  [/^\/api\/chronologies\/?$/, 'chronology'],
  [/^\/api\/contracts(\/from-file)?\/?$/, 'contract'],
  [/^\/api\/projects\/?$/, 'project'],
];

/**
 * Phase 14 — M: work created from inside a matter is linked to it automatically. The web app sends
 * `x-edura-matter-id` on create requests while the person is working "in" a matter; after the create succeeds, the new
 * item is linked (when the caller can edit the matter) and `x-edura-matter-linked` is set on the response. A failed
 * link never fails the create.
 */
@Injectable()
export class MatterAutoLinkInterceptor implements NestInterceptor {
  private readonly logger = new Logger('MatterAutoLink');

  constructor(private readonly links: MatterLinksService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const matterId = req.method === 'POST' ? req.headers[MATTER_CONTEXT_HEADER] : undefined;
    if (typeof matterId !== 'string' || !UUID_RE.test(matterId) || !req.auth) return next.handle();
    const path = (req.originalUrl ?? req.url).split('?')[0]!;
    const type = CREATE_ROUTES.find(([re]) => re.test(path))?.[1];
    if (!type) return next.handle();
    const res = ctx.switchToHttp().getResponse<Response>();
    return next.handle().pipe(mergeMap(async (body: unknown) => {
      const created = Array.isArray(body) ? body : [body];
      let linked = 0;
      for (const item of created.slice(0, 20)) {
        const id = (item as { id?: unknown } | null)?.id;
        if (typeof id !== 'string' || !UUID_RE.test(id)) continue;
        try {
          await this.links.link(req.auth!, matterId, type, id, 'auto');
          linked++;
        } catch (e) {
          this.logger.debug(`auto-link ${type} ${id} → matter ${matterId} skipped: ${(e as Error).message}`);
        }
      }
      if (linked && !res.headersSent) res.setHeader(MATTER_LINKED_HEADER, type);
      return body;
    }));
  }
}
