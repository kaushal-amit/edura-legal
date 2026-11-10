import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, getDb, memories } from '@edura/db';
import { UpsertMemorySchema, type MemoryDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { toMemoryDTO } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

/** Personal memories: always scoped to the calling user. */
@Controller('memories')
export class MemoriesController {
  constructor(private readonly audit: AuditService) {}

  private mine(auth: AuthContext, id: string) {
    return and(eq(memories.id, assertUuid(id, 'Memory')), eq(memories.userId, auth.user.id), eq(memories.workspaceId, auth.workspace.id));
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<MemoryDTO[]> {
    const rows = await getDb().select().from(memories)
      .where(and(eq(memories.userId, auth.user.id), eq(memories.workspaceId, auth.workspace.id)))
      .orderBy(desc(memories.createdAt));
    return rows.map(toMemoryDTO);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(UpsertMemorySchema) body: z.infer<typeof UpsertMemorySchema>): Promise<MemoryDTO> {
    const [row] = await getDb().insert(memories)
      .values({ workspaceId: auth.workspace.id, userId: auth.user.id, category: body.category, content: body.content.trim(), source: 'user' })
      .returning();
    await this.audit.log(auth, 'memory.update', { type: 'memory', id: row!.id }, { op: 'create', category: row!.category });
    return toMemoryDTO(row!);
  }

  @Patch(':id')
  async update(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpsertMemorySchema) body: z.infer<typeof UpsertMemorySchema>,
  ): Promise<MemoryDTO> {
    // Editing (or accepting) a suggested memory makes it the user's own.
    const [row] = await getDb().update(memories)
      .set({ category: body.category, content: body.content.trim(), source: 'user' })
      .where(this.mine(auth, id)).returning();
    if (!row) throw new NotFoundException('Memory not found');
    await this.audit.log(auth, 'memory.update', { type: 'memory', id }, { op: 'update', category: row.category });
    return toMemoryDTO(row);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const deleted = await getDb().delete(memories).where(this.mine(auth, id)).returning({ id: memories.id });
    if (deleted.length === 0) throw new NotFoundException('Memory not found');
    await this.audit.log(auth, 'memory.update', { type: 'memory', id }, { op: 'delete' });
  }
}
