// Phase 11 — B2: hosted MCP server. Endpoints:
//   POST /api/mcp                                          MCP (Streamable HTTP, stateless, OAuth bearer)
//   GET  /.well-known/oauth-protected-resource[/api/mcp]   RFC 9728 protected resource metadata
//   GET  /.well-known/oauth-authorization-server[/api/mcp] RFC 8414 authorization server metadata
//        (both also under /api/.well-known/… for deployments that only route /api to this service)
//   POST /api/oauth/register | GET /api/oauth/authorize | POST /api/oauth/token | POST /api/oauth/revoke
//   GET/POST /api/oauth/consent                            consent page API (web session)
//   GET/PUT /api/mcp-server/settings, GET/DELETE /api/mcp-server/grants[/:id]
// The /.well-known routes sit outside the global /api prefix, so they are added to Express directly.
import { Module, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Express, Request, Response } from 'express';
import { MCP_SCOPES } from '@edura/shared';
import { McpAuthGuard } from './mcp-auth.guard.js';
import { McpController } from './mcp.controller.js';
import { McpSettingsController } from './mcp-settings.controller.js';
import { McpToolsService } from './mcp-tools.service.js';
import { ASM_PATH, MCP_PATH, PRM_PATH, publicBase, resourceUrl, webOrigin } from './mcp-urls.js';
import { McpOAuthController } from './oauth.controller.js';
import { McpOAuthService } from './oauth.service.js';

export function protectedResourceMetadata(base: string) {
  return {
    resource: resourceUrl(base),
    authorization_servers: [base],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Edura Legal',
    resource_documentation: `${webOrigin()}/settings?tab=mcp`,
  };
}

export function authorizationServerMetadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/api/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    revocation_endpoint: `${base}/api/oauth/revoke`,
    scopes_supported: [...MCP_SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
  };
}

function send(res: Response, body: unknown): void {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).json(body);
}

@Module({
  controllers: [McpController, McpOAuthController, McpSettingsController],
  providers: [McpOAuthService, McpToolsService, McpAuthGuard],
})
export class McpServerModule implements OnModuleInit {
  constructor(private readonly adapter: HttpAdapterHost) {}

  onModuleInit(): void {
    const app = this.adapter.httpAdapter?.getInstance?.() as Express | undefined;
    if (!app || typeof app.get !== 'function') return;
    const prm = (req: Request, res: Response) => send(res, protectedResourceMetadata(publicBase(req)));
    const asm = (req: Request, res: Response) => send(res, authorizationServerMetadata(publicBase(req)));
    for (const prefix of ['', '/api']) {
      app.get(prefix + PRM_PATH, prm);
      app.get(prefix + PRM_PATH + MCP_PATH, prm);
      app.get(prefix + ASM_PATH, asm);
      app.get(prefix + ASM_PATH + MCP_PATH, asm);
    }
  }
}
