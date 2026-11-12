import { BadRequestException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, getDb, organisationContexts, organisationContextVersions, users } from '@edura/db';
import {
  ORG_CONTEXT_TEMPLATE, UpdateOrgContextSchema, type OrgContextDTO, type OrgContextSectionInput, type OrgContextVersionDTO,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type Row = typeof organisationContexts.$inferSelect;

/** jsonb does not keep key order, so sections are compared field by field. */
const canon = (s: OrgContextSectionInput[]) => JSON.stringify(s.map((x) => [x.key, x.title, x.body]));
const same = (a: { title: string; sections: OrgContextSectionInput[] }, b: { title: string; sections: OrgContextSectionInput[] }) =>
  a.title === b.title && canon(a.sections) === canon(b.sections);

/**
 * Phase 8 - H1: the workspace's organisation context document (priorities, standard positions, risk appetite, approval
 * thresholds). Members can read it; admins edit it. Every content change saves a new version.
 */
@Controller('org-context')
export class OrgContextController {
  constructor(private readonly audit: AuditService) {}

  private async nameOf(userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const [u] = await getDb().select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
    return u?.name ?? null;
  }

  private async dto(row: Row | undefined): Promise<OrgContextDTO> {
    if (!row) {
      return { exists: false, title: 'Organisation context', sections: [], enabled: true, version: 0, updatedAt: null, updatedByName: null, template: ORG_CONTEXT_TEMPLATE };
    }
    return {
      exists: true, title: row.title, sections: row.sections ?? [], enabled: row.enabled, version: row.version,
      updatedAt: iso(row.updatedAt), updatedByName: await this.nameOf(row.updatedBy), template: ORG_CONTEXT_TEMPLATE,
    };
  }

  private async current(auth: AuthContext): Promise<Row | undefined> {
    const [row] = await getDb().select().from(organisationContexts).where(eq(organisationContexts.workspaceId, auth.workspace.id)).limit(1);
    return row;
  }

  @Get()
  async get(@Auth() auth: AuthContext): Promise<OrgContextDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Not available to guests');
    return this.dto(await this.current(auth));
  }

  @Put()
  @Roles('owner', 'admin')
  async update(@Auth() auth: AuthContext, @ZBody(UpdateOrgContextSchema) body: z.infer<typeof UpdateOrgContextSchema>): Promise<OrgContextDTO> {
    const db = getDb();
    const row = await this.current(auth);
    const next = { title: body.title ?? row?.title ?? 'Organisation context', sections: body.sections ?? row?.sections ?? [] };
    const contentChanged = !row || !same(next, { title: row.title, sections: row.sections ?? [] });
    const enabled = body.enabled ?? row?.enabled ?? true;
    let saved: Row;
    if (!row) {
      const [created] = await db.insert(organisationContexts).values({
        workspaceId: auth.workspace.id, title: next.title, sections: next.sections, enabled, version: 1, updatedBy: auth.user.id,
      }).returning();
      saved = created!;
      await db.insert(organisationContextVersions).values({
        workspaceId: auth.workspace.id, version: 1, title: next.title, sections: next.sections, note: body.note ?? '', createdBy: auth.user.id,
      });
    } else if (contentChanged) {
      const version = row.version + 1;
      const [updated] = await db.update(organisationContexts).set({
        title: next.title, sections: next.sections, enabled, version, updatedBy: auth.user.id, updatedAt: new Date(),
      }).where(eq(organisationContexts.id, row.id)).returning();
      saved = updated!;
      await db.insert(organisationContextVersions).values({
        workspaceId: auth.workspace.id, version, title: next.title, sections: next.sections, note: body.note ?? '', createdBy: auth.user.id,
      });
    } else {
      const [updated] = await db.update(organisationContexts).set({ enabled, updatedAt: new Date() }).where(eq(organisationContexts.id, row.id)).returning();
      saved = updated!;
    }
    ai().invalidateOrgContextCache(auth.workspace.id);
    await this.audit.log(auth, 'orgcontext.update', { type: 'organisation_context', id: saved.id }, {
      version: saved.version, enabled, contentChanged, sections: next.sections.length,
    });
    return this.dto(saved);
  }

  @Get('versions')
  @Roles('owner', 'admin')
  async versions(@Auth() auth: AuthContext): Promise<OrgContextVersionDTO[]> {
    const rows = await getDb().select({ v: organisationContextVersions, name: users.name }).from(organisationContextVersions)
      .leftJoin(users, eq(users.id, organisationContextVersions.createdBy))
      .where(eq(organisationContextVersions.workspaceId, auth.workspace.id))
      .orderBy(desc(organisationContextVersions.version)).limit(100);
    return rows.map(({ v, name }) => ({ version: v.version, title: v.title, sections: v.sections ?? [], note: v.note, createdAt: iso(v.createdAt), createdByName: name ?? null }));
  }

  /** Restoring saves the old content as a new version (history is never rewritten). */
  @Post('versions/:version/restore')
  @HttpCode(200)
  @Roles('owner', 'admin')
  async restore(@Auth() auth: AuthContext, @Param('version') versionParam: string): Promise<OrgContextDTO> {
    const n = Number.parseInt(versionParam, 10);
    if (!Number.isInteger(n) || n < 1) throw new BadRequestException('Invalid version');
    const [old] = await getDb().select().from(organisationContextVersions)
      .where(and(eq(organisationContextVersions.workspaceId, auth.workspace.id), eq(organisationContextVersions.version, n))).limit(1);
    if (!old) throw new NotFoundException('Version not found');
    const out = await this.update(auth, { title: old.title, sections: old.sections ?? [], note: `Restored version ${n}` });
    await this.audit.log(auth, 'orgcontext.restore', { type: 'organisation_context', id: auth.workspace.id }, { from: n, to: out.version });
    return out;
  }
}
