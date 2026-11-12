import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';

/** Normalises every error to `{statusCode, message, details?}`. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let statusCode = 500;
    let message = 'Internal server error';
    let details: unknown;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') message = body;
      else if (body && typeof body === 'object') {
        const b = body as { message?: unknown; details?: unknown };
        if (Array.isArray(b.message)) message = b.message.join('; ');
        else if (typeof b.message === 'string') message = b.message;
        else message = exception.message;
        details = b.details;
      }
    } else if (isMulterError(exception)) {
      statusCode = exception.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      message = exception.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : exception.message;
    } else if (hasHttpStatus(exception)) {
      // body-parser and similar middleware errors
      statusCode = exception.status;
      message = statusCode < 500 ? exception.message : message;
      // Phase 11 — B1: coded refusals from the model layer (e.g. credits_exhausted, HTTP 402) keep their details.
      const d = (exception as { details?: { code?: unknown } }).details;
      if (statusCode < 500 && d && typeof d.code === 'string') details = d;
    } else {
      const err = exception as Error;
      this.logger.error(err?.stack ?? String(exception));
    }

    if (res.headersSent) {
      // Mid-stream failure (SSE / download): nothing sensible to send; just end.
      if (!res.writableEnded) res.end();
      return;
    }
    res.status(statusCode).json(details === undefined ? { statusCode, message } : { statusCode, message, details });
  }
}

function isMulterError(e: unknown): e is Error & { code: string } {
  return e instanceof Error && e.name === 'MulterError';
}
function hasHttpStatus(e: unknown): e is Error & { status: number } {
  const s = (e as { status?: unknown })?.status;
  return e instanceof Error && typeof s === 'number' && s >= 400 && s < 600;
}
