import { randomBytes } from 'node:crypto';
import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, getDb, isNull, scimTokens, users } from '@edura/db';
import { CreateScimTokenSchema, type ScimTokenCreatedDTO, type ScimTokenDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { hashToken } from '../common/guards.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type TokenRow = typeof scimTokens.$inferSelect;

function toDto(t: TokenRow, creator: { id: string; name: string } | null): ScimTokenDTO {
  return {
    id: t.id,
    name: t.name,
    createdAt: t.createdAt.toISOString(),
    createdBy: creator,
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    revokedAt: t.revokedAt?.toISOString() ?? null,
  };
}

/** Admin management of SCIM bearer tokens (session-authenticated). */
@Controller('scim/tokens')
@Roles('owner', 'admin')
export class ScimTokensController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<ScimTokenDTO[]> {
    const rows = await getDb().select({ token: scimTokens, creatorId: users.id, creatorName: users.name }).from(scimTokens)
      .leftJoin(users, eq(users.id, scimTokens.createdBy))
      .where(eq(scimTokens.workspaceId, auth.workspace.id))
      .orderBy(desc(scimTokens.createdAt));
    return rows.map((r) => toDto(r.token, r.creatorId ? { id: r.creatorId, name: r.creatorName ?? '' } : null));
  }

  /** The plaintext token is returned once; only its sha256 is stored. */
  @Post()
  @HttpCode(201)
  async create(@Auth() auth: AuthContext, @ZBody(CreateScimTokenSchema) body: z.infer<typeof CreateScimTokenSchema>): Promise<ScimTokenCreatedDTO> {
    const token = 'edscim_' + randomBytes(32).toString('base64url');
    const [row] = await getDb().insert(scimTokens).values({
      workspaceId: auth.workspace.id, name: body.name, tokenHash: hashToken(token), createdBy: auth.user.id,
    }).returning();
    await this.audit.log(auth, 'scim.token', { type: 'scim_token', id: row!.id }, { op: 'create', name: body.name });
    return { ...toDto(row!, { id: auth.user.id, name: auth.user.name }), token };
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'SCIM token');
    const db = getDb();
    const [row] = await db.select().from(scimTokens)
      .where(and(eq(scimTokens.id, id), eq(scimTokens.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('SCIM token not found');
    if (row.revokedAt) return;
    await db.update(scimTokens).set({ revokedAt: new Date() })
      .where(and(eq(scimTokens.id, id), eq(scimTokens.workspaceId, auth.workspace.id), isNull(scimTokens.revokedAt)));
    await this.audit.log(auth, 'scim.token', { type: 'scim_token', id }, { op: 'revoke', name: row.name });
  }
}
