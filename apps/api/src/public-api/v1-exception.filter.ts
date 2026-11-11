import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import type { V1ErrorType } from '@edura/shared';

export function errorType(status: number): V1ErrorType {
  switch (status) {
    case 400: return 'invalid_request';
    case 401: return 'authentication_error';
    case 403: return 'permission_denied';
    case 404: return 'not_found';
    case 409: return 'conflict';
    case 413: return 'payload_too_large';
    case 422: return 'unprocessable';
    case 429: return 'rate_limited';
    default: return status >= 500 ? 'api_error' : 'invalid_request';
  }
}

/** Builds the public error body `{error: {type, message, details?}}`. */
export function v1Error(status: number, message: string, details?: unknown) {
  return { error: { type: errorType(status), message, ...(details === undefined ? {} : { details }) } };
}

/** Public API errors: always `{error: {type, message, details?}}` (guards, pipes and handlers alike). */
@Catch()
export class V1ExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('PublicApi');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let message = 'Internal server error';
    let details: unknown;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') message = body;
      else if (body && typeof body === 'object') {
        const b = body as { message?: unknown; details?: unknown; error?: { message?: unknown; details?: unknown } };
        if (b.error && typeof b.error === 'object' && typeof b.error.message === 'string') { message = b.error.message; details = b.error.details; }
        else if (Array.isArray(b.message)) message = b.message.join('; ');
        else if (typeof b.message === 'string') message = b.message;
        else message = exception.message;
        if (details === undefined) details = b.details;
      }
    } else if (exception instanceof Error && exception.name === 'MulterError') {
      const code = (exception as Error & { code?: string }).code;
      status = code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      message = code === 'LIMIT_FILE_SIZE' ? 'File is too large' : exception.message;
    } else if (exception instanceof Error && typeof (exception as { status?: unknown }).status === 'number') {
      const s = (exception as unknown as { status: number }).status;
      if (s >= 400 && s < 600) { status = s; message = s < 500 ? exception.message : message; }
    } else {
      this.logger.error((exception as Error)?.stack ?? String(exception));
    }
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    res.status(status).json(v1Error(status, message, details));
  }
}
