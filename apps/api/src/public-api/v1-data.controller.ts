import { BadRequestException, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import type { z as z4 } from 'zod/v4';
import {
  and, asc, desc, documents, domainEvents, eq, getDb, inArray, intakeRequests, intakeRequestTypes, sql,
} from '@edura/db';
import {
  V1CreateIntake, type V1DocumentDTO, type V1EventPageDTO, type V1IntakeRequestDTO, type V1IntakeSubmitted, type V1IntakeTypeDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { AllowViewer, Auth, isAdminRole, type AuthContext } from '../common/types.js';
import {
  announceNewRequest, answersFor, fieldsOf, insertRequest, isTeam, queueIntake, requestDetail, requireRequest, summaries,
} from '../intake/intake.service.js';
import { Scope } from './api-key.guard.js';
import { list, V1Controller } from './v1.common.js';
import { v1Document, v1Event, v1Intake } from './v1.mappers.js';
import { V1Body } from './v1.pipe.js';

@V1Controller('intake')
export class V1IntakeController {
  constructor(private readonly audit: AuditService) {}

  @Get('types')
  @Scope('intake')
  async types(@Auth() auth: AuthContext): Promise<{ data: V1IntakeTypeDTO[] }> {
    const rows = await getDb().select().from(intakeRequestTypes)
      .where(and(eq(intakeRequestTypes.workspaceId, auth.workspace.id), eq(intakeRequestTypes.active, true)))
      .orderBy(asc(intakeRequestTypes.sortOrder), asc(intakeRequestTypes.name));
    return list(rows.map((t) => ({
      id: t.id, name: t.name, description: t.description,
      fields: fieldsOf(t).map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, ...(f.options ? { options: f.options } : {}) })),
    })));
  }

  /** Team members see the workspace's requests; others see their own (same rule as the web queue). */
  @Get('requests')
  @Scope('intake')
  async list(@Auth() auth: AuthContext): Promise<{ data: V1IntakeRequestDTO[] }> {
    const conds = [eq(intakeRequests.workspaceId, auth.workspace.id)];
    if (!isTeam(auth)) conds.push(eq(intakeRequests.requesterUserId, auth.user.id));
    const rows = await getDb().select().from(intakeRequests).where(and(...conds)).orderBy(desc(intakeRequests.createdAt)).limit(200);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return list((await summaries(rows)).map((s) => {
      const row = byId.get(s.id);
      return v1Intake({ ...s, createdAt: row?.createdAt?.toISOString(), updatedAt: row?.updatedAt?.toISOString() } as typeof s);
    }));
  }

  /** JSON submission (channel `api`); attachments go through the web form or the email channel. */
  @Post('requests')
  @HttpCode(201)
  @AllowViewer()
  @Scope('intake')
  async create(@Auth() auth: AuthContext, @V1Body(V1CreateIntake) body: z4.infer<typeof V1CreateIntake>): Promise<z4.infer<typeof V1IntakeSubmitted>> {
    const [type] = await getDb().select().from(intakeRequestTypes)
      .where(and(eq(intakeRequestTypes.id, body.typeId), eq(intakeRequestTypes.workspaceId, auth.workspace.id))).limit(1);
    if (!type || !type.active) throw new BadRequestException('This request type is not available');
    const { answers, fields } = answersFor(type, body.answers);
    const row = await insertRequest({
      workspaceId: auth.workspace.id, typeId: type.id, title: body.title, description: body.description,
      answers, status: 'new', priority: 'normal', channel: 'api',
      requesterUserId: auth.user.id, requesterName: auth.user.name, requesterEmail: auth.user.email, metadata: {},
    });
    await queueIntake(row.id, 'triage');
    await this.audit.log(auth, 'intake.submit', { type: 'intake_request', id: row.id }, { reference: row.reference, typeId: type.id, files: 0, fields: fields.length, via: 'api' });
    await announceNewRequest(row);
    return { id: row.id, reference: row.reference };
  }

  @Get('requests/:id')
  @Scope('intake')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1IntakeRequestDTO> {
    const row = await requireRequest(auth, id);
    const detail = await requestDetail(auth, row);
    return v1Intake({ ...detail, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() } as typeof detail);
  }
}

@V1Controller('documents')
export class V1DocumentsController {
  constructor(private readonly access: AccessService) {}

  @Get()
  @Scope('documents:read')
  async list(@Auth() auth: AuthContext, @Query('projectId') projectId?: string, @Query('matterId') matterId?: string): Promise<{ data: V1DocumentDTO[] }> {
    const conds = [eq(documents.workspaceId, auth.workspace.id)];
    if (projectId) conds.push(eq(documents.projectId, assertUuid(projectId, 'Project')));
    if (matterId) conds.push(eq(documents.matterId, assertUuid(matterId, 'Matter')));
    const rows = await getDb().select().from(documents).where(and(...conds)).orderBy(desc(documents.updatedAt)).limit(200);
    const visible: typeof rows = [];
    for (const d of rows) {
      // Owner, admin, share, or (once wired by the editor agent) the linked project / matter; walls apply.
      if (await this.access.permissionFor(auth, 'document', d.id, d.ownerId)) visible.push(d);
    }
    return list(visible.map((d) => v1Document(d, false)));
  }

  @Get(':id')
  @Scope('documents:read')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1DocumentDTO> {
    assertUuid(id, 'Document');
    const [d] = await getDb().select().from(documents).where(and(eq(documents.id, id), eq(documents.workspaceId, auth.workspace.id))).limit(1);
    if (!d) throw new NotFoundException('Document not found');
    await this.access.resource(auth, 'document', id, d.ownerId, 'view', 'Document');
    return v1Document(d, true);
  }
}

/** Opaque cursor: base64url of `<created_at with microseconds>|<id>`. */
const encodeCursor = (ts: string, id: string) => Buffer.from(`${ts}|${id}`, 'utf8').toString('base64url');
function decodeCursor(raw: string): { ts: string; id: string } {
  const [ts, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  if (!ts || !id || !/^\d{4}-\d{2}-\d{2}[ T][\d:.]+(Z|[+-]\d{2}(:?\d{2})?)?$/.test(ts) || !/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Invalid cursor');
  return { ts, id };
}
/** Events younger than this are left for the next poll, so a late commit is never skipped by the cursor. */
const SETTLE_MS = 2_000;

@V1Controller('events')
export class V1EventsController {
  @Get()
  @Scope('events:read')
  async list(
    @Auth() auth: AuthContext, @Query('after') after?: string, @Query('types') types?: string, @Query('limit') limitRaw?: string,
  ): Promise<V1EventPageDTO> {
    // Events span the whole workspace (titles and ids of any resource), so only owners' and admins' keys may read them.
    if (!isAdminRole(auth.role)) throw new ForbiddenException('Only keys created by workspace owners or admins can list events');
    const limit = Math.min(200, Math.max(1, Number.parseInt(limitRaw ?? '50', 10) || 50));
    const conds = [
      eq(domainEvents.workspaceId, auth.workspace.id),
      sql`${domainEvents.createdAt} < now() - (${SETTLE_MS} * interval '1 millisecond')`,
    ];
    if (typeof after === 'string' && after) {
      const c = decodeCursor(after);
      conds.push(sql`(${domainEvents.createdAt} > ${c.ts}::timestamptz or (${domainEvents.createdAt} = ${c.ts}::timestamptz and ${domainEvents.id}::text > ${c.id}))`);
    }
    const typeList = typeof types === 'string' ? types.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20) : [];
    if (typeList.length) conds.push(inArray(domainEvents.type, typeList));
    const rows = await getDb().select({ e: domainEvents, ts: sql<string>`${domainEvents.createdAt}::text` }).from(domainEvents)
      .where(and(...conds)).orderBy(asc(domainEvents.createdAt), sql`${domainEvents.id}::text`).limit(limit);
    const last = rows[rows.length - 1];
    return { data: rows.map((r) => v1Event(r.e)), nextCursor: last ? encodeCursor(last.ts, last.e.id) : (after || null) };
  }
}
