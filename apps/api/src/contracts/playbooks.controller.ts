import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { z } from 'zod';
import { and, asc, auditEvents, desc, eq, getDb, notInArray, playbookRules, playbooks, sql } from '@edura/db';
import {
  CreatePlaybookSchema, GeneratePlaybookSchema, PutPlaybookRulesSchema, SeedPlaybooksSchema, UpdatePlaybookSchema,
  type PlaybookDTO, type PlaybookDetailDTO, type PlaybookRuleInput, type PlaybookTemplateDTO,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { Auth, type AuthContext } from '../common/types.js';
import { UploadFiles, uploadName } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContractsService, type PlaybookRow } from './contracts.service.js';

type RuleInsert = Omit<PlaybookRuleInput, 'id'>;

@Controller('playbooks')
export class PlaybooksController {
  constructor(
    private readonly svc: ContractsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private async insertRules(playbookId: string, rules: RuleInsert[]): Promise<void> {
    if (!rules.length) return;
    await getDb().insert(playbookRules).values(rules.map((r, i) => ({
      playbookId, ordinal: i, title: r.title, standardPosition: r.standardPosition,
      fallbackPositions: r.fallbackPositions ?? [], redFlags: r.redFlags ?? [], guidance: r.guidance ?? '', severity: r.severity ?? 'medium',
    })));
  }

  private async createPlaybook(auth: AuthContext, p: {
    name: string; description: string; contractType: string; partySide: string; published: boolean; rules: RuleInsert[]; metadata?: Record<string, unknown>;
  }): Promise<PlaybookRow> {
    const [row] = await getDb().insert(playbooks).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: p.name, description: p.description,
      contractType: p.contractType, partySide: p.partySide, published: p.published, metadata: p.metadata ?? {},
    }).returning();
    await this.insertRules(row!.id, p.rules);
    return row!;
  }

  /** Creates the built-in templates that don't exist yet (by template name). Returns the created rows. */
  private async seed(auth: AuthContext, only?: string[]): Promise<PlaybookRow[]> {
    const existing = await getDb().select({ name: playbooks.name, metadata: playbooks.metadata }).from(playbooks)
      .where(eq(playbooks.workspaceId, auth.workspace.id));
    const have = new Set(existing.flatMap((p) => [p.name, typeof p.metadata?.template === 'string' ? p.metadata.template : '']));
    const created: PlaybookRow[] = [];
    for (const t of ai().CONTRACT_PLAYBOOK_TEMPLATES) {
      if (only?.length && !only.includes(t.name)) continue;
      if (have.has(t.name)) continue;
      const row = await this.createPlaybook(auth, {
        name: t.name, description: t.description, contractType: t.contractType, partySide: t.partySide,
        published: true, rules: t.rules, metadata: { template: t.name },
      });
      created.push(row);
      await this.audit.log(auth, 'playbook.create', { type: 'playbook', id: row.id }, { template: t.name, seeded: true, rules: t.rules.length });
    }
    return created;
  }

  /** First visit: seed the example playbooks once per workspace (never again after that, even if deleted). */
  private async autoSeed(auth: AuthContext): Promise<void> {
    if (auth.role === 'viewer' || auth.role === 'guest') return;
    const db = getDb();
    const [any] = await db.select({ id: playbooks.id }).from(playbooks).where(eq(playbooks.workspaceId, auth.workspace.id)).limit(1);
    if (any) return;
    const [seededBefore] = await db.select({ id: auditEvents.id }).from(auditEvents).where(and(
      eq(auditEvents.workspaceId, auth.workspace.id), eq(auditEvents.action, 'playbook.create'), sql`${auditEvents.metadata}->>'seeded' = 'true'`,
    )).limit(1);
    if (!seededBefore) await this.seed(auth);
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<PlaybookDTO[]> {
    await this.autoSeed(auth);
    const rows = await getDb().select().from(playbooks).where(eq(playbooks.workspaceId, auth.workspace.id)).orderBy(desc(playbooks.updatedAt));
    const roles = await this.svc.memberRoles(auth, rows.map((r) => r.id)); // Phase 7 — D: editor / viewer roles
    return this.svc.playbookDTOs(auth, rows.filter((p) => this.svc.canSeePlaybook(auth, p, roles.get(p.id))));
  }

  @Get('templates')
  async templates(@Auth() auth: AuthContext): Promise<PlaybookTemplateDTO[]> {
    const existing = await getDb().select({ name: playbooks.name, metadata: playbooks.metadata }).from(playbooks)
      .where(eq(playbooks.workspaceId, auth.workspace.id));
    const have = new Set(existing.flatMap((p) => [p.name, typeof p.metadata?.template === 'string' ? p.metadata.template : '']));
    return ai().CONTRACT_PLAYBOOK_TEMPLATES.map((t) => ({
      name: t.name, description: t.description, contractType: t.contractType, partySide: t.partySide, ruleCount: t.rules.length, exists: have.has(t.name),
    }));
  }

  @Post('seed')
  @HttpCode(200)
  async seedRoute(@Auth() auth: AuthContext, @ZBody(SeedPlaybooksSchema) body: z.infer<typeof SeedPlaybooksSchema>): Promise<PlaybookDTO[]> {
    return this.svc.playbookDTOs(auth, await this.seed(auth, body.templates));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreatePlaybookSchema) body: z.infer<typeof CreatePlaybookSchema>): Promise<PlaybookDetailDTO> {
    const row = await this.createPlaybook(auth, body);
    await this.audit.log(auth, 'playbook.create', { type: 'playbook', id: row.id }, { name: row.name, rules: body.rules.length });
    return this.svc.playbookDetail(auth, row);
  }

  /** Draft a playbook from a gold-standard contract: multipart `files` (one file) or JSON `{fileId}`. */
  @Post('generate')
  @UseInterceptors(UploadFiles())
  async generate(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() raw: Record<string, unknown>,
  ): Promise<PlaybookDetailDTO> {
    let fileName: string; let text: string;
    const name = typeof raw?.name === 'string' ? raw.name.slice(0, 200) : undefined;
    const partySide = typeof raw?.partySide === 'string' ? raw.partySide.slice(0, 120) : undefined;
    if (uploaded?.length) {
      const f = uploaded[0]!;
      fileName = uploadName(f);
      const ext = retrieval().fileExtension(fileName);
      try {
        retrieval().validateUpload(fileName, f.size);
        text = (await retrieval().parseDocument(f.buffer, ext)).text;
      } catch (e) {
        throw new BadRequestException(`Could not read ${fileName}: ${(e as Error).message}`);
      }
    } else {
      const parsed = GeneratePlaybookSchema.safeParse(raw);
      if (!parsed.success) throw new BadRequestException("Upload a file (multipart field 'files') or pass {fileId}");
      const { file } = await this.access.file(auth, parsed.data.fileId, 'view');
      fileName = file.name;
      text = (await retrieval().getFileText(file.id))?.text ?? '';
      if (!text) {
        const content = await retrieval().readFileContent(file.id);
        text = (await retrieval().parseDocument(content.buffer, file.ext)).text;
      }
    }
    if (text.trim().length < 200) throw new BadRequestException('The document has too little text to build a playbook from');
    let draft;
    try {
      draft = await ai().generatePlaybookFromContract({ workspaceId: auth.workspace.id, userId: auth.user.id, allowed: auth.workspace.settings?.allowedModelTiers, fileName, text, name, partySide });
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    const row = await this.createPlaybook(auth, { ...draft, published: false, metadata: { generatedFrom: fileName } });
    await this.audit.log(auth, 'playbook.create', { type: 'playbook', id: row.id }, { generatedFrom: fileName, rules: draft.rules.length });
    return this.svc.playbookDetail(auth, row);
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<PlaybookDetailDTO> {
    return this.svc.playbookDetail(auth, await this.svc.playbook(auth, id, 'view'));
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdatePlaybookSchema) body: z.infer<typeof UpdatePlaybookSchema>): Promise<PlaybookDetailDTO> {
    await this.svc.playbook(auth, id, 'edit');
    const [row] = await getDb().update(playbooks).set({ ...body, updatedAt: new Date() }).where(eq(playbooks.id, id)).returning();
    await this.audit.log(auth, 'playbook.update', { type: 'playbook', id }, { fields: Object.keys(body) });
    return this.svc.playbookDetail(auth, row!);
  }

  /** Replaces the ordered rule list. Rules sent with their id are updated in place (findings stay linked). */
  @Put(':id/rules')
  async putRules(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(PutPlaybookRulesSchema) body: z.infer<typeof PutPlaybookRulesSchema>): Promise<PlaybookDetailDTO> {
    const p = await this.svc.playbook(auth, id, 'edit');
    const db = getDb();
    const current = await db.select({ id: playbookRules.id }).from(playbookRules).where(eq(playbookRules.playbookId, id)).orderBy(asc(playbookRules.ordinal));
    const known = new Set(current.map((r) => r.id));
    await db.transaction(async (tx) => {
      const keep = body.rules.map((r) => r.id).filter((x): x is string => !!x && known.has(x));
      await tx.delete(playbookRules).where(keep.length
        ? and(eq(playbookRules.playbookId, id), notInArray(playbookRules.id, keep))
        : eq(playbookRules.playbookId, id));
      for (const [i, r] of body.rules.entries()) {
        const values = {
          ordinal: i, title: r.title, standardPosition: r.standardPosition, fallbackPositions: r.fallbackPositions,
          redFlags: r.redFlags, guidance: r.guidance, severity: r.severity,
        };
        if (r.id && known.has(r.id)) await tx.update(playbookRules).set(values).where(eq(playbookRules.id, r.id));
        else await tx.insert(playbookRules).values({ playbookId: id, ...values });
      }
      await tx.update(playbooks).set({ updatedAt: new Date() }).where(eq(playbooks.id, id));
    });
    await this.audit.log(auth, 'playbook.update', { type: 'playbook', id }, { rules: body.rules.length });
    return this.svc.playbookDetail(auth, { ...p, updatedAt: new Date() });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const p = await this.svc.playbook(auth, id, 'edit');
    await getDb().delete(playbooks).where(eq(playbooks.id, id));
    await this.audit.log(auth, 'playbook.delete', { type: 'playbook', id }, { name: p.name });
  }
}

