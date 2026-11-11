import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { recordHttpRequest } from '@edura/observability';

/** The route template (for example /api/files/:id), so label values stay low-cardinality. */
export function routeTemplate(req: Request): string {
  const path = (req.route as { path?: unknown } | undefined)?.path;
  if (typeof path !== 'string') return 'unmatched';
  return `${req.baseUrl ?? ''}${path}`;
}

/**
 * Times every HTTP request into edura_http_request_duration_seconds. It measures when the response closes, so it does
 * not change how the handler's observable behaves (SSE streams included).
 */
@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const start = process.hrtime.bigint();
    let done = false;
    res.once('close', () => {
      if (done) return;
      done = true;
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      recordHttpRequest(req.method, routeTemplate(req), res.statusCode, seconds);
    });
    return next.handle();
  }
}
