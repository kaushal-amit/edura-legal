import {
  BadGatewayException, BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, Logger, NotFoundException, Param, Patch,
  Post, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, desc, eq, getDb, playbookBuilderSessions, playbookRules, playbooks } from '@edura/db';
import {
  BUILDER_MAX_SOURCES, BUILDER_SOURCE_MAX_CHARS, BuilderAddSourcesSchema, BuilderDraftSchema, BuilderMessageSchema, BuilderSaveSchema,
  BuilderTestSchema, CreateBuilderSessionSchema, ruleColumns,
  type BuilderMessageDTO, type BuilderRule, type BuilderSessionDTO, type BuilderSessionSummaryDTO, type BuilderSourceDTO, type BuilderTestDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { Feature } from '../common/features.js';
import { UploadFiles, uploadName } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContractsService } from './contracts.service.js';
import { PlaybookP7Controller, type PlaybookDetailP7DTO } from './playbook-p7.controller.js';

type SessionRow = typeof playbookBuilderSessions.$inferSelect;
interface StoredSource { id: string; fileId: string | null; fileName: string; text: string; addedAt: string }

const sourcesOf = (s: SessionRow) => (s.sources ?? []) as unknown as StoredSource[];
const messagesOf = (s: SessionRow) => (s.messages ?? []) as unknown as BuilderMessageDTO[];
const draftOf = (s: SessionRow) => (s.draft ?? []) as unknown as BuilderRule[];

/**
 * Phase 7 — D5: the playbook builder. A private conversation per user: upload templates / precedents, ask the
 * assistant to draft or change rules (each citing the source clauses), test the draft on a sample contract,
 * then save it as a playbook.
 */
@Feature('playbook_builder')
@Controller('playbook-builder/sessions')
export class PlaybookBuilderController {
  private readonly logger = new Logger('PlaybookBuilder');

  constructor(
    private readonly svc: ContractsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private ctx(auth: AuthContext) {
    return { workspaceId: auth.workspace.id, userId: auth.user.id, allowed: auth.workspace.settings?.allowedModelTiers };
  }

  private assertCanBuild(auth: AuthContext) {
    if (auth.role === 'viewer' || auth.role === 'guest') throw new BadRequestException('Your role cannot create playbooks');
  }

  private async load(auth: AuthContext, id: string): Promise<SessionRow> {
    assertUuid(id, 'Session');
    const [s] = await getDb().select().from(playbookBuilderSessions).where(and(
      eq(playbookBuilderSessions.id, id), eq(playbookBuilderSessions.workspaceId, auth.workspace.id), eq(playbookBuilderSessions.userId, auth.user.id),
    )).limit(1);
    if (!s) throw new NotFoundException('Builder session not found');
    return s;
  }

  private dto(s: SessionRow): BuilderSessionDTO {
    return {
      id: s.id, name: s.name, contractType: s.contractType, partySide: s.partySide, status: s.status, playbookId: s.playbookId,
      sources: sourcesOf(s).map((x): BuilderSourceDTO => ({ id: x.id, fileId: x.fileId, fileName: x.fileName, chars: x.text.length, addedAt: x.addedAt })),
      messages: messagesOf(s), draft: draftOf(s), test: (s.test ?? null) as BuilderTestDTO | null,
      createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt),
    };
  }

  private async update(id: string, patch: Partial<typeof playbookBuilderSessions.$inferInsert>): Promise<SessionRow> {
    const [row] = await getDb().update(playbookBuilderSessions).set({ ...patch, updatedAt: new Date() }).where(eq(playbookBuilderSessions.id, id)).returning();
    return row!;
  }

  private modelFailure(e: unknown, what: string): never {
    if (e instanceof HttpException) throw e;
    this.logger.error(`${what} failed: ${(e as Error).stack ?? e}`);
    throw new BadGatewayException(`The assistant could not ${what}. Please try again.`);
  }

  /** Text of an upload or a readable Vault file. */
  private async readText(auth: AuthContext, uploaded: Express.Multer.File | null, fileId: string | null): Promise<{ fileId: string | null; fileName: string; text: string }> {
    if (uploaded) {
      const fileName = uploadName(uploaded);
      try {
        retrieval().validateUpload(fileName, uploaded.size);
        return { fileId: null, fileName, text: (await retrieval().parseDocument(uploaded.buffer, retrieval().fileExtension(fileName))).text };
      } catch (e) {
        throw new BadRequestException(`Could not read ${fileName}: ${(e as Error).message}`);
      }
    }
    const { file } = await this.access.file(auth, fileId!, 'view');
    let text = (await retrieval().getFileText(file.id))?.text ?? '';
    if (!text) {
      const content = await retrieval().readFileContent(file.id);
      text = (await retrieval().parseDocument(content.buffer, file.ext)).text;
    }
    return { fileId: file.id, fileName: file.name, text };
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<BuilderSessionSummaryDTO[]> {
    const rows = await getDb().select().from(playbookBuilderSessions)
      .where(and(eq(playbookBuilderSessions.workspaceId, auth.workspace.id), eq(playbookBuilderSessions.userId, auth.user.id)))
      .orderBy(desc(playbookBuilderSessions.updatedAt)).limit(100);
    return rows.map((s) => ({
      id: s.id, name: s.name, status: s.status, playbookId: s.playbookId, ruleCount: draftOf(s).length, sourceCount: sourcesOf(s).length, updatedAt: iso(s.updatedAt),
    }));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateBuilderSessionSchema) body: z.infer<typeof CreateBuilderSessionSchema>): Promise<BuilderSessionDTO> {
    this.assertCanBuild(auth);
    const [row] = await getDb().insert(playbookBuilderSessions).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, name: body.name || 'New playbook',
      contractType: body.contractType || 'General', partySide: body.partySide ?? '',
    }).returning();
    await this.audit.log(auth, 'playbook.builder', { type: 'playbook_builder', id: row!.id }, { op: 'create' });
    return this.dto(row!);
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<BuilderSessionDTO> {
    return this.dto(await this.load(auth, id));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const s = await this.load(auth, id);
    await getDb().delete(playbookBuilderSessions).where(eq(playbookBuilderSessions.id, s.id));
  }

  /** Manual edits: name, type, side and the draft rules. */
  @Patch(':id')
  async patch(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(BuilderDraftSchema) body: z.infer<typeof BuilderDraftSchema>): Promise<BuilderSessionDTO> {
    const s = await this.load(auth, id);
    return this.dto(await this.update(s.id, {
      ...(body.name ? { name: body.name } : {}), ...(body.contractType !== undefined ? { contractType: body.contractType || 'General' } : {}),
      ...(body.partySide !== undefined ? { partySide: body.partySide } : {}), ...(body.rules ? { draft: body.rules as unknown as Record<string, unknown>[] } : {}),
    }));
  }

  /** Add templates / precedents: multipart `files`, or JSON `{fileIds}` (Vault files the caller can read). */
  @Post(':id/sources')
  @UseInterceptors(UploadFiles())
  async addSources(@Auth() auth: AuthContext, @Param('id') id: string, @UploadedFiles() uploaded: Express.Multer.File[] | undefined, @Body() raw: Record<string, unknown>): Promise<BuilderSessionDTO> {
    const s = await this.load(auth, id);
    const items: Array<{ up: Express.Multer.File | null; fileId: string | null }> = [];
    if (uploaded?.length) items.push(...uploaded.map((up) => ({ up, fileId: null })));
    else {
      const parsed = BuilderAddSourcesSchema.safeParse(raw ?? {});
      if (!parsed.success) throw new BadRequestException("Upload files (multipart field 'files') or pass {fileIds}");
      items.push(...parsed.data.fileIds.map((fileId) => ({ up: null, fileId })));
    }
    const existing = sourcesOf(s);
    if (existing.length + items.length > BUILDER_MAX_SOURCES) throw new BadRequestException(`A builder session holds at most ${BUILDER_MAX_SOURCES} sources`);
    const added: StoredSource[] = [];
    for (const it of items) {
      const t = await this.readText(auth, it.up, it.fileId);
      if (t.text.trim().length < 100) throw new BadRequestException(`${t.fileName} has too little text to draft rules from`);
      added.push({ id: randomUUID().slice(0, 8), fileId: t.fileId, fileName: t.fileName, text: t.text.slice(0, BUILDER_SOURCE_MAX_CHARS), addedAt: new Date().toISOString() });
    }
    const patch: Partial<typeof playbookBuilderSessions.$inferInsert> = { sources: [...existing, ...added] as unknown as Record<string, unknown>[] };
    if (!existing.length && s.name === 'New playbook' && added[0]) {
      const d = ai().builderDefaults(added[0].fileName, added[0].text);
      patch.name = d.name;
      if (s.contractType === 'General') patch.contractType = d.contractType;
    }
    await this.audit.log(auth, 'playbook.builder', { type: 'playbook_builder', id: s.id }, { op: 'sources', files: added.map((a) => a.fileName) });
    return this.dto(await this.update(s.id, patch));
  }

  @Delete(':id/sources/:sourceId')
  async removeSource(@Auth() auth: AuthContext, @Param('id') id: string, @Param('sourceId') sourceId: string): Promise<BuilderSessionDTO> {
    const s = await this.load(auth, id);
    return this.dto(await this.update(s.id, { sources: sourcesOf(s).filter((x) => x.id !== sourceId) as unknown as Record<string, unknown>[] }));
  }

  /** One conversation turn: the assistant replies and returns the complete updated draft. */
  @Post(':id/messages')
  async message(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(BuilderMessageSchema) body: z.infer<typeof BuilderMessageSchema>): Promise<BuilderSessionDTO> {
    const s = await this.load(auth, id);
    const history = messagesOf(s);
    let turn;
    try {
      turn = await ai().builderTurn({
        ...this.ctx(auth), name: s.name, contractType: s.contractType, partySide: s.partySide, sources: sourcesOf(s), draft: draftOf(s),
        history: history.map((m) => ({ role: m.role, content: m.content })), message: body.content,
      });
    } catch (e) {
      this.modelFailure(e, 'update the draft');
    }
    const now = new Date().toISOString();
    const messages: BuilderMessageDTO[] = [
      ...history,
      { id: randomUUID(), role: 'user' as const, content: body.content, changes: [], createdAt: now },
      { id: randomUUID(), role: 'assistant' as const, content: turn.reply, changes: turn.changes, createdAt: now },
    ].slice(-200);
    return this.dto(await this.update(s.id, {
      messages: messages as unknown as Record<string, unknown>[], draft: turn.rules as unknown as Record<string, unknown>[],
    }));
  }

  /** Runs the draft on a sample contract (multipart `files` or `{fileId}`); nothing is stored except the results. */
  @Post(':id/test')
  @UseInterceptors(UploadFiles())
  async test(@Auth() auth: AuthContext, @Param('id') id: string, @UploadedFiles() uploaded: Express.Multer.File[] | undefined, @Body() raw: Record<string, unknown>): Promise<BuilderSessionDTO> {
    const s = await this.load(auth, id);
    const draft = draftOf(s);
    if (!draft.length) throw new BadRequestException('Draft some rules before testing');
    let sample;
    if (uploaded?.length) sample = await this.readText(auth, uploaded[0]!, null);
    else {
      const parsed = BuilderTestSchema.safeParse(raw ?? {});
      if (!parsed.success) throw new BadRequestException("Upload a sample contract (multipart field 'files') or pass {fileId}");
      sample = await this.readText(auth, null, parsed.data.fileId);
    }
    if (sample.text.trim().length < 100) throw new BadRequestException('The sample contract has too little text');
    let results;
    try {
      results = await ai().testDraftPlaybook({ ...this.ctx(auth), fileName: sample.fileName, text: sample.text, rules: draft, params: { party: s.partySide } });
    } catch (e) {
      this.modelFailure(e, 'test the draft');
    }
    const test: BuilderTestDTO = { fileName: sample.fileName, ranAt: new Date().toISOString(), results };
    await this.audit.log(auth, 'playbook.builder', { type: 'playbook_builder', id: s.id }, { op: 'test', file: sample.fileName, rules: draft.length });
    return this.dto(await this.update(s.id, { test: test as unknown as Record<string, unknown> }));
  }

  /** Saves the draft as a new playbook (or replaces the rules of the playbook it was saved as before). */
  @Post(':id/save')
  async save(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(BuilderSaveSchema) body: z.infer<typeof BuilderSaveSchema>): Promise<{ session: BuilderSessionDTO; playbook: PlaybookDetailP7DTO }> {
    this.assertCanBuild(auth);
    const s = await this.load(auth, id);
    const draft = draftOf(s);
    if (!draft.length) throw new BadRequestException('The draft has no rules');
    const db = getDb();
    const name = body.name ?? s.name;
    let playbookId = s.playbookId;
    if (playbookId) {
      const p = await this.svc.playbook(auth, playbookId, 'edit').catch(() => null);
      if (!p) playbookId = null;
    }
    const rows = draft.map((r, i) => ({ ordinal: i, ...ruleColumns({ ...r, id: undefined }) }));
    await db.transaction(async (tx) => {
      if (playbookId) {
        await tx.update(playbooks).set({ name, contractType: s.contractType, partySide: s.partySide, published: body.published, updatedAt: new Date() }).where(eq(playbooks.id, playbookId));
        await tx.delete(playbookRules).where(eq(playbookRules.playbookId, playbookId));
      } else {
        const [p] = await tx.insert(playbooks).values({
          workspaceId: auth.workspace.id, ownerId: auth.user.id, name, description: `Built in conversation from ${sourcesOf(s).map((x) => x.fileName).join(', ') || 'chat'}.`.slice(0, 2000),
          contractType: s.contractType, partySide: s.partySide, published: body.published, metadata: { builderSessionId: s.id },
        }).returning();
        playbookId = p!.id;
      }
      await tx.insert(playbookRules).values(rows.map((r) => ({ playbookId: playbookId!, ...r })));
    });
    const updated = await this.update(s.id, { status: 'saved', playbookId, name });
    await this.audit.log(auth, s.playbookId ? 'playbook.update' : 'playbook.create', { type: 'playbook', id: playbookId! }, { builderSessionId: s.id, rules: rows.length });
    const p = await this.svc.playbook(auth, playbookId!, 'view');
    return { session: this.dto(updated), playbook: await new PlaybookP7Controller(this.svc, this.audit).detail(auth, p) };
  }
}
