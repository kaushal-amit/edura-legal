// Phase 6 — Settings → API keys. Members (owner, admin, member) create keys that act as themselves; viewers are
// read-only (RolesGuard) and guests are refused by GuestGuard (deny by default), so neither can create keys.
// Owners and admins see and revoke every key in the workspace; members see and revoke their own.
import { BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import { and, apiKeys, count, desc, eq, getDb, inArray, isNull, users } from '@edura/db';
import { ADMIN_ONLY_SCOPES, CreateApiKeySchema, type ApiKeyCreatedDTO, type ApiKeyDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { generateApiKey, toApiKeyDTO, type ApiKeyRow } from '../public-api/keys.js';
import { Feature } from '../common/features.js';
import { roleHasSensitiveExports } from '../preview-p11/p11.service.js'; // Phase 11 — B3

const MAX_ACTIVE_KEYS_PER_USER = 25;

@Feature('public_api')
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly audit: AuditService) {}

  private async dtos(rows: ApiKeyRow[]): Promise<ApiKeyDTO[]> {
    const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
    const people = ids.length ? await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids)) : [];
    const byId = new Map(people.map((p) => [p.id, p]));
    return rows.map((r) => toApiKeyDTO(r, r.createdBy ? byId.get(r.createdBy) ?? null : null));
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<ApiKeyDTO[]> {
    const conds = [eq(apiKeys.workspaceId, auth.workspace.id)];
    if (!isAdminRole(auth.role)) conds.push(eq(apiKeys.createdBy, auth.user.id));
    return this.dtos(await getDb().select().from(apiKeys).where(and(...conds)).orderBy(desc(apiKeys.createdAt)).limit(500));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateApiKeySchema) body: z.infer<typeof CreateApiKeySchema>): Promise<ApiKeyCreatedDTO> {
    if (auth.role === 'guest' || auth.role === 'viewer') throw new ForbiddenException('Only workspace members can create API keys');
    const scopes = [...new Set(body.scopes)];
    const adminOnly = scopes.filter((s) => ADMIN_ONLY_SCOPES.includes(s));
    if (adminOnly.length && !isAdminRole(auth.role)) throw new ForbiddenException(`Only owners and admins can grant ${adminOnly.join(', ')}`);
    const [n] = await getDb().select({ n: count() }).from(apiKeys)
      .where(and(eq(apiKeys.workspaceId, auth.workspace.id), eq(apiKeys.createdBy, auth.user.id), isNull(apiKeys.revokedAt)));
    if ((n?.n ?? 0) >= MAX_ACTIVE_KEYS_PER_USER) throw new BadRequestException(`You can have at most ${MAX_ACTIVE_KEYS_PER_USER} active keys; revoke one first`);
    // Phase 11 — B3: only an admin whose role holds the sensitive-exports capability can grant it to a key.
    if (body.sensitiveExports && (!isAdminRole(auth.role) || !(await roleHasSensitiveExports(auth.workspace.id, auth.role)))) {
      throw new ForbiddenException('Only owners and admins whose role holds the sensitive-exports capability can grant it to a key');
    }
    const { key, prefix, secretHash } = generateApiKey();
    const [row] = await getDb().insert(apiKeys).values({
      workspaceId: auth.workspace.id, createdBy: auth.user.id, name: body.name, prefix, secretHash, scopes,
      rateLimitPerMinute: body.rateLimitPerMinute,
      expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86_400_000) : null,
      metadata: body.sensitiveExports ? { sensitiveExports: true } : {},
    }).returning();
    await this.audit.log(auth, 'api_key.create', { type: 'api_key', id: row!.id }, { name: body.name, prefix, scopes, rateLimitPerMinute: body.rateLimitPerMinute, expiresInDays: body.expiresInDays ?? null });
    const [dto] = await this.dtos([row!]);
    return { apiKey: dto!, key };
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'API key');
    const [row] = await getDb().select().from(apiKeys).where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, auth.workspace.id))).limit(1);
    if (!row || (row.createdBy !== auth.user.id && !isAdminRole(auth.role))) throw new NotFoundException('API key not found');
    if (row.revokedAt) return;
    await getDb().update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id));
    await this.audit.log(auth, 'api_key.revoke', { type: 'api_key', id }, { prefix: row.prefix, name: row.name, ownKey: row.createdBy === auth.user.id });
  }
}
