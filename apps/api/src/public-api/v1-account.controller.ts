import { All, Controller, Get, NotFoundException, Req, Res, UseFilters } from '@nestjs/common';
import type { Request, Response } from 'express';
import { buildOpenApiDocument, type V1MeDTO } from '@edura/shared';
import { Auth, Public, type AuthContext } from '../common/types.js';
import { Scope, type ApiKeyRequest } from './api-key.guard.js';
import { renderDocsPage } from './docs-page.js';
import { V1Controller } from './v1.common.js';
import { V1ExceptionFilter } from './v1-exception.filter.js';

function serverUrl(req: Request): string {
  return `${req.protocol}://${req.get('host') ?? 'localhost'}/api`;
}

/** The OpenAPI document and the docs page: public, no key needed. */
@Controller('v1')
@Public()
@UseFilters(V1ExceptionFilter)
export class V1DocsController {
  @Get('openapi.json')
  openapi(@Req() req: Request): Record<string, unknown> {
    return buildOpenApiDocument({ serverUrl: serverUrl(req) });
  }

  @Get('docs')
  docs(@Req() req: Request, @Res() res: Response): void {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(renderDocsPage(buildOpenApiDocument({ serverUrl: serverUrl(req) })));
  }
}

@V1Controller('')
export class V1AccountController {
  @Get('me')
  @Scope(null)
  me(@Auth() auth: AuthContext, @Req() req: ApiKeyRequest): V1MeDTO {
    const k = req.apiKey!;
    return {
      user: { id: auth.user.id, name: auth.user.name, email: auth.user.email },
      workspace: { id: auth.workspace.id, name: auth.workspace.name },
      role: auth.role,
      apiKey: { id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, rateLimitPerMinute: k.rateLimitPerMinute, expiresAt: k.expiresAt?.toISOString() ?? null },
    };
  }
}

/** Last v1 route: unknown /api/v1 paths answer with the public error shape (after key checks). */
@V1Controller('')
export class V1FallbackController {
  @All('*path')
  @Scope(null)
  notFound(@Req() req: Request): never {
    throw new NotFoundException(`No such endpoint: ${req.method} ${req.path}`);
  }
}
