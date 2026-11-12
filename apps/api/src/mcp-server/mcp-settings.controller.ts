// Phase 11 — B2: Settings → MCP server (admins switch it on and restrict redirect URIs) and
// Settings → Connected assistants (members revoke their grants; admins see and revoke everyone's).
import { Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { z } from 'zod';
import { and, desc, eq, getDb, isNull, mcpClients, mcpGrants, users } from '@edura/db';
import {
  MCP_SCOPE_TOOLS, MCP_SCOPES, McpSettingsSchema, type McpGrantDTO, type McpScope, type McpSettingsDTO, type McpToolName,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { AllowViewer, Auth, Roles, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { ASM_PATH, publicBase, resourceMetadataUrl, resourceUrl } from './mcp-urls.js';
import { McpOAuthService } from './oauth.service.js';

@Controller('mcp-server')
export class McpSettingsController {
  constructor(private readonly oauth: McpOAuthService, private readonly audit: AuditService) {}

  private async dto(auth: AuthContext, req: Request): Promise<McpSettingsDTO> {
    const s = await this.oauth.settings(auth.workspace.id);
    const base = publicBase(req);
    return {
      enabled: s.enabled,
      redirectPatterns: isAdminRole(auth.role) ? s.redirectPatterns : [],
      serverUrl: resourceUrl(base),
      resourceMetadataUrl: resourceMetadataUrl(base),
      authorizationServerUrl: base + ASM_PATH,
      scopes: MCP_SCOPES.map((id) => ({ id, tools: MCP_SCOPE_TOOLS[id] })),
      tools: MCP_SCOPES.flatMap((scope) => MCP_SCOPE_TOOLS[scope].map((name) => ({ name: name as McpToolName, scope }))),
      updatedAt: s.updatedAt?.toISOString() ?? null,
    };
  }

  @Get('settings')
  settings(@Auth() auth: AuthContext, @Req() req: Request): Promise<McpSettingsDTO> {
    return this.dto(auth, req);
  }

  @Put('settings')
  @Roles('owner', 'admin')
  async save(@Auth() auth: AuthContext, @Req() req: Request, @ZBody(McpSettingsSchema) body: z.infer<typeof McpSettingsSchema>): Promise<McpSettingsDTO> {
    await this.oauth.saveSettings(auth, body);
    return this.dto(auth, req);
  }

  /** Active grants: the caller's own, or (`?all=1`, admins) everyone's in the workspace. */
  @Get('grants')
  async grants(@Auth() auth: AuthContext, @Query('all') all?: string): Promise<McpGrantDTO[]> {
    const everyone = all === '1' || all === 'true';
    if (everyone && !isAdminRole(auth.role)) throw new ForbiddenException('Only admins can see every connected assistant');
    const rows = await getDb().select({ grant: mcpGrants, client: mcpClients, user: users }).from(mcpGrants)
      .innerJoin(mcpClients, eq(mcpClients.id, mcpGrants.clientId))
      .innerJoin(users, eq(users.id, mcpGrants.userId))
      .where(and(eq(mcpGrants.workspaceId, auth.workspace.id), isNull(mcpGrants.revokedAt), everyone ? undefined : eq(mcpGrants.userId, auth.user.id)))
      .orderBy(desc(mcpGrants.createdAt))
      .limit(500);
    return rows.map(({ grant, client, user }) => ({
      id: grant.id,
      client: { id: client.clientId, name: client.name, uri: client.clientUri },
      user: { id: user.id, name: user.name, email: user.email },
      scopes: (grant.scopes as McpScope[]),
      createdAt: grant.createdAt.toISOString(),
      lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
      mine: user.id === auth.user.id,
    }));
  }

  @Delete('grants/:id')
  @AllowViewer()
  @HttpCode(204)
  async revoke(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Connection');
    const [row] = await getDb().select({ grant: mcpGrants, client: mcpClients }).from(mcpGrants)
      .innerJoin(mcpClients, eq(mcpClients.id, mcpGrants.clientId))
      .where(and(eq(mcpGrants.id, id), eq(mcpGrants.workspaceId, auth.workspace.id), isNull(mcpGrants.revokedAt))).limit(1);
    if (!row || (row.grant.userId !== auth.user.id && !isAdminRole(auth.role))) throw new NotFoundException('Connection not found');
    await this.oauth.revokeGrant(row.grant.id, auth.user.id);
    await this.audit.log(auth, 'mcp.revoke', { type: 'mcp_grant', id: row.grant.id }, {
      client: row.client.name, clientId: row.client.clientId, userId: row.grant.userId, via: row.grant.userId === auth.user.id ? 'self' : 'admin',
    });
  }
}
