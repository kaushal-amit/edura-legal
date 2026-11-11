import {
  Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter, type NestMiddleware,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { scimTokens, users, workspaces } from '@edura/db';

export const SCIM_CONTENT_TYPE = 'application/scim+json';
export const SCIM_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
export const SCIM_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';

export type ScimType =
  | 'invalidFilter' | 'tooMany' | 'uniqueness' | 'mutability' | 'invalidSyntax' | 'invalidPath'
  | 'noTarget' | 'invalidValue' | 'invalidVers' | 'sensitive';

/** A SCIM protocol error (RFC 7644 §3.12). */
export class ScimError extends HttpException {
  constructor(status: number, detail: string, readonly scimType?: ScimType) {
    super(detail, status);
  }
}

export interface ScimContext {
  tokenId: string;
  workspace: typeof workspaces.$inferSelect;
  /** The admin who created the token; used as the actor in audit events. */
  actor: typeof users.$inferSelect;
  token: typeof scimTokens.$inferSelect;
  ip: string | null;
}
export type ScimRequest = Request & { scim?: ScimContext };

export function sendScim(res: Response, status: number, body?: unknown, location?: string): void {
  if (location) res.setHeader('Location', location);
  if (status === 204 || body === undefined) {
    res.status(status).end();
    return;
  }
  res.status(status).type(SCIM_CONTENT_TYPE).send(JSON.stringify(body));
}

function errorBody(status: number, detail: string, scimType?: ScimType) {
  return { schemas: [SCIM_ERROR_SCHEMA], status: String(status), ...(scimType ? { scimType } : {}), detail };
}

/** Every SCIM route answers errors in the SCIM error schema, as application/scim+json. */
@Catch()
export class ScimExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('SCIM');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let detail = 'Internal server error';
    let scimType: ScimType | undefined;
    if (exception instanceof ScimError) {
      status = exception.getStatus();
      detail = exception.message;
      scimType = exception.scimType;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const b = exception.getResponse();
      detail = typeof b === 'string' ? b : typeof (b as { message?: unknown }).message === 'string'
        ? (b as { message: string }).message : exception.message;
      if (status === 400) scimType = 'invalidValue';
    } else {
      this.logger.error((exception as Error)?.stack ?? String(exception));
    }
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="SCIM"');
    sendScim(res, status, errorBody(status, detail, scimType));
  }
}

const MAX_BODY = 1024 * 1024;

/**
 * The app's JSON parser only handles application/json. SCIM clients send application/scim+json,
 * so this parses those bodies for the SCIM routes (1 MB limit).
 */
export class ScimBodyMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const ct = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!ct.startsWith(SCIM_CONTENT_TYPE) || (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0)) {
      next();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (c: Buffer) => {
      if (failed) return;
      size += c.length;
      if (size > MAX_BODY) {
        failed = true;
        sendScim(res, 413, errorBody(413, 'Request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (failed) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) { req.body = {}; next(); return; }
      try {
        req.body = JSON.parse(text);
      } catch {
        sendScim(res, 400, errorBody(400, 'Request body is not valid JSON', 'invalidSyntax'));
        return;
      }
      next();
    });
    req.on('error', () => {
      if (!failed) { failed = true; sendScim(res, 400, errorBody(400, 'Could not read the request body', 'invalidSyntax')); }
    });
  }
}
