import {
  BadGatewayException, BadRequestException, Body, Controller, ConflictException, ForbiddenException, Get, HttpCode, HttpException, Logger,
  NotFoundException, Param, Post, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { z } from 'zod';
import { and, asc, customAgents, eq, getDb, playbookRules, type files } from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import {
  ADDIN_MAX_ATTACHMENT_BYTES, ADDIN_MAX_ATTACHMENTS, ADDIN_MAX_TEXT_CHARS, AddinDraftReplySchema, AddinEmailSchema,
  AddinPlaybookReviewSchema, AddinSaveEmailSchema, AddinSuggestionsSchema, AddinSummarizeSchema,
  type AddinDraftReplyDTO, type AddinEmailInput, type AddinEmailSummaryDTO, type AddinPlaybookReviewDTO, type AddinSaveEmailDTO,
  type AddinSuggestionsDTO, type FileDTO,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { toFileDTO } from '../common/mappers.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { UploadFiles, uploadName } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContractsService } from '../contracts/contracts.service.js';
import {
  AddinAlternativesSchema, AddinWordAgentRunSchema,
  type AddinAlternativesDTO, type AddinWordAgentDTO, type AddinWordAgentRunDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
// Phase 8 — W
import {
  AddinAlternativesP8Schema, AddinDraftReplyP8Schema, AddinEditFeedbackSchema, AddinOutlookAgentRunSchema, AddinPresetSchema, AddinReviewDraftSchema,
  AddinSuggestionsP8Schema, AddinTemplatePrefillSchema, AddinTemplateScanSchema, ADDIN_OUTLOOK_MAX_ATTACHMENT_BYTES, findTemplatePlaceholders,
  type AddinOutlookAgentRunDTO, type AddinPresetResultDTO, type AddinReviewDraftDTO, type AddinSuggestionsP8DTO, type AddinTemplatePrefillDTO,
  type AddinTemplateScanDTO, type KnowledgeSourceId, type MemorySuggestionDTO, DEFAULT_WORKSPACE_SETTINGS,
} from '@edura/shared';
import { buildAddinEml, emlFileName } from './eml.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Multipart text fields arrive as strings; treat '', 'null' and 'undefined' as absent. */
function field(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t && t !== 'null' && t !== 'undefined' ? t : undefined;
}

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    throw new BadRequestException(r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ') || 'Validation failed');
  }
  return r.data;
}

/** A buffer posing as a multer upload, for the JSON (base64) forms of the endpoints. */
function asUpload(name: string, mimetype: string, buffer: Buffer): Express.Multer.File {
  return { originalname: Buffer.from(name, 'utf8').toString('latin1'), mimetype, buffer, size: buffer.length } as Express.Multer.File;
}

function decodeBase64(b64: string, what: string): Buffer {
  const clean = b64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) throw new BadRequestException(`${what} is not valid base64`);
  return Buffer.from(clean, 'base64');
}

/**
 * Word and Outlook add-in endpoints. The task panes call these with `Authorization: Bearer <token>`
 * from the pairing flow (see auth/addin-auth.controller.ts); cookies work too. Guests are refused by
 * the GuestGuard (no /addin route is on their allow-list).
 */
@Controller('addin')
export class AddinController {
  private readonly logger = new Logger('Addin');

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly contractsSvc: ContractsService,
  ) {}

  private ctx(auth: AuthContext) {
    return { workspaceId: auth.workspace.id, userId: auth.user.id, allowedModelTiers: auth.workspace.settings?.allowedModelTiers };
  }

  private modelFailure(e: unknown, what: string): never {
    if (e instanceof HttpException) throw e;
    // Phase 8 — W: DLP blocks (422), usage limits (429) and validation errors raised in the AI layer keep their status.
    const status = (e as { status?: unknown }).status;
    if (typeof status === 'number' && status >= 400 && status < 500) throw new HttpException((e as Error).message, status);
    this.logger.error(`${what} failed: ${(e as Error).stack ?? e}`);
    throw new BadGatewayException(`The assistant could not ${what}. Please try again.`);
  }

  /**
   * Phase 8 — W: resolves what a prompt is grounded in. Projects and knowledge sources go through the same check as an
   * Assist turn (AccessService.assertContext: readable projects, sources enabled for the workspace); the style and model are
   * validated like Assist's (a style the user cannot see, or a model that is not allowed, falls back to none / Auto, and the
   * response says what was applied). Memory and the organisation context are added by the AI layer.
   */
  private async context(
    auth: AuthContext,
    c: { projectIds?: string[]; sources?: KnowledgeSourceId[]; styleId?: string | null; model?: string | null },
    query: string,
  ) {
    const projectIds = [...new Set(c.projectIds ?? [])];
    const sources = [...new Set(c.sources ?? [])];
    await this.access.assertContext(auth, { projectIds, sources, fileIds: [] });
    return ai().resolveAddinContext({
      workspaceId: auth.workspace.id, userId: auth.user.id, query, projectIds, sources, styleId: c.styleId ?? undefined, model: c.model ?? undefined,
    });
  }

  // ───────────────────────── Word ─────────────────────────

  /** Edit suggestions for the document or the selection. Read-only (nothing is stored), so viewers may use it. */
  @AllowViewer()
  @Post('word/suggestions')
  @HttpCode(200)
  async suggestions(@Auth() auth: AuthContext, @ZBody(AddinSuggestionsP8Schema) body: z.infer<typeof AddinSuggestionsP8Schema>): Promise<AddinSuggestionsP8DTO> {
    // Phase 8 — W: same access checks as Assist (projects, knowledge sources), the chosen style and model, memory and organisation context.
    const resolved = await this.context(auth, body, `${body.instruction}\n${body.text.slice(0, 1500)}`);
    let playbook: { name: string; rules: { title: string; standardPosition: string; fallbackPositions: string[]; redFlags: string[]; guidance: string }[] } | null = null;
    if (body.playbookId) {
      const p = await this.contractsSvc.playbook(auth, body.playbookId, 'view');
      const rules = await getDb().select().from(playbookRules).where(eq(playbookRules.playbookId, p.id)).orderBy(asc(playbookRules.ordinal));
      playbook = {
        name: p.name,
        rules: rules.map((r) => ({
          title: r.title, standardPosition: r.standardPosition, fallbackPositions: r.fallbackPositions ?? [], redFlags: r.redFlags ?? [], guidance: r.guidance,
        })),
      };
    }
    try {
      const out = await ai().suggestAddinEdits({ ...this.ctx(auth), text: body.text, scope: body.scope, instruction: body.instruction, playbook, extra: resolved.extra });
      return { ...out, applied: resolved.applied };
    } catch (e) {
      this.modelFailure(e, 'suggest edits');
    }
  }

  private async playbookContext(auth: AuthContext, playbookId: string | null | undefined) {
    if (!playbookId) return null;
    const p = await this.contractsSvc.playbook(auth, playbookId, 'view');
    const rules = await getDb().select().from(playbookRules).where(eq(playbookRules.playbookId, p.id)).orderBy(asc(playbookRules.ordinal));
    return {
      name: p.name,
      rules: rules.map((r) => ({ title: r.title, standardPosition: r.standardPosition, fallbackPositions: r.fallbackPositions ?? [], redFlags: r.redFlags ?? [], guidance: r.guidance })),
    };
  }

  /** Phase 7 — D7: 2-3 alternative wordings per edit, shown side by side. Read-only, so viewers may use it. */
  @AllowViewer()
  @Post('word/alternatives')
  @HttpCode(200)
  async alternatives(@Auth() auth: AuthContext, @ZBody(AddinAlternativesP8Schema) body: z.infer<typeof AddinAlternativesP8Schema>): Promise<AddinAlternativesDTO> {
    const resolved = await this.context(auth, body, `${body.instruction}\n${body.text.slice(0, 1500)}`);
    const playbook = await this.playbookContext(auth, body.playbookId);
    try {
      const out = await ai().suggestAddinAlternatives({ ...this.ctx(auth), text: body.text, scope: body.scope, instruction: body.instruction, playbook, count: body.count, extra: resolved.extra });
      await this.audit.log(auth, 'addin.alternatives', null, { scope: body.scope, suggestions: out.suggestions.length, count: body.count });
      return out;
    } catch (e) {
      this.modelFailure(e, 'suggest alternatives');
    }
  }

  /** Phase 7 — D7: custom agents the caller can run whose deliverable is text (no required file inputs). */
  @Get('word/agents')
  async wordAgents(@Auth() auth: AuthContext): Promise<AddinWordAgentDTO[]> {
    if (!ai().customAgentRoleMayRun(auth.role)) return [];
    const rows = await ai().runnableCustomAgents(auth.workspace.id, auth.user.id, auth.role);
    return rows.filter(({ row }) => !row.archived).map(({ row, access }) => {
      const version = ai().customAgentVersionToRun(row, access);
      const config = ai().customAgentConfigAt(row, version) ?? ai().customAgentConfig(row);
      return { row, version, config };
    }).filter(({ config }) => !config.inputs.some((f) => f.type === 'file' && f.required))
      .map(({ row, version, config }) => ({ id: row.id, name: config.name, handle: row.handle, description: config.description, version, inputs: config.inputs.filter((f) => f.type !== 'file') }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Phase 7 — D7: runs a text-based custom agent over the open document (nothing is stored). */
  @Post('word/agents/:id/run')
  @HttpCode(200)
  async runWordAgent(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(AddinWordAgentRunSchema) body: z.infer<typeof AddinWordAgentRunSchema>): Promise<AddinWordAgentRunDTO> {
    const { row, version, config, inputs } = await this.agentToRun(auth, id, body.inputs);
    const resolved = await this.context(auth, {}, `${body.task}\n${body.text.slice(0, 1500)}`);
    try {
      const out = await ai().runWordCustomAgent({ ...this.ctx(auth), config, inputs, task: body.task, text: body.text, scope: body.scope, extra: resolved.extra });
      await this.audit.log(auth, 'addin.agent_run', { type: 'custom_agent', id: row.id }, { version, scope: body.scope, chars: body.text.length });
      return { agentId: row.id, agentName: config.name, version, markdown: out.markdown, passages: out.passages };
    } catch (e) {
      this.modelFailure(e, 'run the agent');
    }
  }

  /** The agent the caller may run, its version and validated inputs (shared by the Word and Outlook runs). */
  private async agentToRun(auth: AuthContext, id: string, rawInputs: Record<string, string | boolean>) {
    assertUuid(id, 'Agent');
    if (!ai().customAgentRoleMayRun(auth.role)) throw new ForbiddenException('Your role cannot run agents');
    const [row] = await getDb().select().from(customAgents).where(and(eq(customAgents.id, id), eq(customAgents.workspaceId, auth.workspace.id))).limit(1);
    const access = row ? await ai().customAgentAccessFor(row, auth.user.id, auth.role) : null;
    if (!row || !access) throw new NotFoundException('Agent not found');
    if (!ai().customAgentLevelAtLeast(access.level, 'run')) throw new ForbiddenException('You need run access to this agent');
    if (row.archived) throw new ConflictException('This agent is archived');
    const version = ai().customAgentVersionToRun(row, access);
    const config = ai().customAgentConfigAt(row, version) ?? ai().customAgentConfig(row);
    const { inputs, errors } = ai().normaliseCustomAgentInputs(config.inputs, rawInputs);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const missing = ai().customAgentRequiredInputs(config).filter((k) => !inputs[k]);
    if (missing.length) {
      const labels = missing.map((k) => config.inputs.find((f) => f.key === k)?.label ?? k);
      throw new BadRequestException(`Fill in: ${labels.join(', ')}`);
    }
    return { row, version, config, inputs };
  }

  /**
   * Review the open document against a playbook: stores the file, creates a contract (version 1) and
   * starts the Contracts review, exactly as POST /api/contracts with autoReview does. The pane then polls
   * GET /api/contracts/:id. multipart: `files` (the .docx) + `playbookId` (+ `projectId`); or JSON
   * `{fileName, docxBase64 | text, playbookId, projectId?}`.
   */
  @Post('word/playbook-review')
  @UseInterceptors(UploadFiles())
  async playbookReview(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() raw: Record<string, unknown>,
  ): Promise<AddinPlaybookReviewDTO> {
    let upload: Express.Multer.File;
    let playbookId: string | undefined;
    let projectId: string | null = null;
    if (uploaded?.length) {
      if (uploaded.length > 1) throw new BadRequestException('Send one document');
      upload = uploaded[0]!;
      playbookId = field(raw.playbookId);
      projectId = field(raw.projectId) ?? null;
      if (!playbookId) throw new BadRequestException('Choose a playbook');
      parse(z.string().uuid(), playbookId);
    } else {
      const body = parse(AddinPlaybookReviewSchema, raw);
      playbookId = body.playbookId;
      projectId = body.projectId ?? null;
      const name = body.fileName.replace(/[\\/]/g, ' ').trim();
      upload = body.docxBase64
        ? asUpload(/\.docx$/i.test(name) ? name : `${name.replace(/\.[a-z0-9]{1,5}$/i, '')}.docx`, DOCX_MIME, decodeBase64(body.docxBase64, 'docxBase64'))
        : asUpload(`${name.replace(/\.[a-z0-9]{1,5}$/i, '')}.txt`, 'text/plain', Buffer.from(body.text!, 'utf8'));
    }
    // Same path as POST /contracts: project access, storage, detection, contract + version 1, audit, review.
    const created = await this.contractsSvc.createFromUpload(auth, upload, {
      playbookId, projectId: projectId ? parse(z.string().uuid(), projectId) : null,
      autoReview: true, source: 'word-addin', versionNote: 'Sent from the Word add-in',
    });
    return { contractId: created.contractId, fileId: created.fileId };
  }

  // ───────────────────────── Phase 8 — W: Word presets and templates ─────────────────────────

  /**
   * Preset actions over the document or selection: proofread, translate, redact, convert to template, fill template.
   * Everything comes back as suggestions the pane applies as tracked changes. Read-only (nothing is stored).
   */
  @AllowViewer()
  @Post('word/preset')
  @HttpCode(200)
  async preset(@Auth() auth: AuthContext, @ZBody(AddinPresetSchema) body: z.infer<typeof AddinPresetSchema>): Promise<AddinPresetResultDTO> {
    if (body.preset === 'translate' && !body.language) throw new BadRequestException('Choose a language to translate into');
    const modelBacked = body.preset === 'proofread' || body.preset === 'translate' || body.preset === 'to_template';
    const resolved = await this.context(auth, modelBacked ? body : {}, `${body.preset} ${body.instruction ?? ''}\n${body.text.slice(0, 1500)}`);
    try {
      const out = await ai().runAddinPreset({ ...this.ctx(auth), input: body, extra: resolved.extra, applied: resolved.applied });
      await this.audit.log(auth, 'addin.preset', null, {
        preset: body.preset, scope: body.scope, chars: body.text.length, suggestions: out.suggestions.length,
        ...(body.preset === 'redact' ? { entities: out.entities?.reduce((n, e) => n + e.count, 0) ?? 0 } : {}),
      });
      return out;
    } catch (e) {
      this.modelFailure(e, `run ${body.preset.replace('_', ' ')}`);
    }
  }

  /** The placeholders in a template ([Party A], {{Effective Date}}). Deterministic. */
  @AllowViewer()
  @Post('word/template/scan')
  @HttpCode(200)
  async templateScan(@ZBody(AddinTemplateScanSchema) body: z.infer<typeof AddinTemplateScanSchema>): Promise<AddinTemplateScanDTO> {
    return { placeholders: findTemplatePlaceholders(body.text) };
  }

  /** Values for a template's placeholders read from a Vault file the caller can view (never stored). */
  @AllowViewer()
  @Post('word/template/prefill')
  @HttpCode(200)
  async templatePrefill(@Auth() auth: AuthContext, @ZBody(AddinTemplatePrefillSchema) body: z.infer<typeof AddinTemplatePrefillSchema>): Promise<AddinTemplatePrefillDTO> {
    const found = await this.access.file(auth, body.fileId, 'view');
    const file = ('file' in found ? found.file : found) as { id: string; name: string };
    const resolved = await this.context(auth, { styleId: body.styleId, model: body.model }, body.placeholders.join(' '));
    try {
      const labels = [...new Set(body.placeholders)];
      const out = await ai().prefillAddinTemplate({ ...this.ctx(auth), labels, fileId: file.id, fileName: file.name, extra: resolved.extra });
      await this.audit.log(auth, 'addin.template_prefill', { type: 'file', id: file.id }, { placeholders: labels.length, found: Object.keys(out.values).length });
      return { fileName: out.fileName, values: out.values, found: Object.keys(out.values).length };
    } catch (e) {
      this.modelFailure(e, 'read the file');
    }
  }

  /**
   * Edits the user accepted in an add-in. When a lasting preference shows (a cue in the instruction, or the same wording swap
   * repeated) a pending "Remember this?" suggestion is stored; the pane accepts or dismisses it through /memory-p7/suggestions.
   */
  @Post('edit-feedback')
  @HttpCode(200)
  async editFeedback(@Auth() auth: AuthContext, @ZBody(AddinEditFeedbackSchema) body: z.infer<typeof AddinEditFeedbackSchema>): Promise<{ suggestion: MemorySuggestionDTO | null }> {
    const suggestion = await ai().analyzeAddinEditFeedback({
      workspaceId: auth.workspace.id, userId: auth.user.id, input: body,
      settings: { ...DEFAULT_WORKSPACE_SETTINGS, ...(auth.workspace.settings ?? {}) },
    });
    await this.audit.log(auth, 'addin.edit_feedback', null, { host: body.host, preset: body.preset ?? null, edits: body.edits.length, suggested: Boolean(suggestion) });
    if (suggestion) await this.audit.log(auth, 'memory.suggest', { type: 'memory_suggestion', id: suggestion.id }, { category: suggestion.category, source: 'addin' });
    return { suggestion };
  }

  // ───────────────────────── Outlook ─────────────────────────

  @AllowViewer()
  @Post('outlook/summarize')
  @HttpCode(200)
  async summarize(@Auth() auth: AuthContext, @ZBody(AddinSummarizeSchema) body: z.infer<typeof AddinSummarizeSchema>): Promise<AddinEmailSummaryDTO> {
    try {
      return await ai().summarizeAddinEmail({ ...this.ctx(auth), email: body.email });
    } catch (e) {
      this.modelFailure(e, 'summarise this email');
    }
  }

  /** A reply draft grounded in Vault projects the caller can read. Nothing is stored or sent. */
  @AllowViewer()
  @Post('outlook/draft-reply')
  @HttpCode(200)
  async draftReply(@Auth() auth: AuthContext, @ZBody(AddinDraftReplyP8Schema) body: z.infer<typeof AddinDraftReplyP8Schema>): Promise<AddinDraftReplyDTO> {
    const projectIds = [...new Set(body.projectIds)];
    for (const id of projectIds) await this.access.project(auth, id, 'view');
    // Phase 8 — W: knowledge sources, writing style, model, memory and organisation context (the Vault projects are searched by the reply itself).
    const resolved = await this.context(auth, { sources: body.sources, styleId: body.styleId, model: body.model }, `${body.email.subject}\n${body.instruction ?? ''}`);
    try {
      return await ai().draftAddinReply({ ...this.ctx(auth), email: body.email, instruction: body.instruction ?? null, projectIds, extra: resolved.extra });
    } catch (e) {
      this.modelFailure(e, 'draft a reply');
    }
  }

  /**
   * Save the email (as .eml) and its attachments to a Vault project and ingest them.
   * multipart: `projectId`, `email` (JSON), attachments in `files`; or JSON `{projectId, email, attachments}`.
   */
  @Post('outlook/save')
  @UseInterceptors(UploadFiles())
  async saveEmail(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() raw: Record<string, unknown>,
  ): Promise<AddinSaveEmailDTO> {
    let projectId: string;
    let email: AddinEmailInput;
    let attachments: Express.Multer.File[];
    if (typeof raw.email === 'string') {
      projectId = parse(z.string().uuid(), field(raw.projectId));
      let json: unknown;
      try { json = JSON.parse(raw.email); } catch { throw new BadRequestException('email: must be JSON'); }
      email = parse(AddinEmailSchema, json);
      attachments = uploaded ?? [];
    } else {
      const body = parse(AddinSaveEmailSchema, raw);
      projectId = body.projectId;
      email = body.email;
      attachments = body.attachments.map((a) => asUpload(a.name, 'application/octet-stream', decodeBase64(a.contentBase64, a.name)));
    }
    if (attachments.length > ADDIN_MAX_ATTACHMENTS) throw new BadRequestException(`Save at most ${ADDIN_MAX_ATTACHMENTS} attachments at once`);
    if (email.body.length > ADDIN_MAX_TEXT_CHARS) throw new BadRequestException('The email is too long');
    await this.access.project(auth, projectId, 'edit');

    const saved: FileDTO[] = [];
    const skipped: AddinSaveEmailDTO['skipped'] = [];
    const store = async (name: string, mimeType: string, buffer: Buffer, kind: 'email' | 'attachment'): Promise<void> => {
      let row: typeof files.$inferSelect;
      try {
        row = await retrieval().saveUpload({ workspaceId: auth.workspace.id, userId: auth.user.id, projectId, name, mimeType, buffer });
      } catch (e) {
        const err = e as Error & { statusCode?: number };
        if (err.name === 'UploadValidationError' || err.statusCode === 400) {
          if (kind === 'email') throw new BadRequestException(err.message);
          skipped.push({ name, reason: err.message });
          return;
        }
        throw e;
      }
      await enqueueIngest({ fileId: row.id }).catch((e: Error) => this.logger.error(`enqueue ingest ${row.id}: ${e.message}`));
      await this.audit.log(auth, 'file.upload', { type: 'file', id: row.id }, { name: row.name, sizeBytes: row.sizeBytes, projectId, source: 'outlook-addin', kind });
      saved.push(toFileDTO(row));
    };

    await store(emlFileName(email.subject), 'message/rfc822', buildAddinEml(email), 'email');
    for (const a of attachments) {
      const name = uploadName(a);
      if (a.buffer.length > ADDIN_MAX_ATTACHMENT_BYTES) {
        skipped.push({ name, reason: `Larger than ${Math.round(ADDIN_MAX_ATTACHMENT_BYTES / 1048576)} MB` });
        continue;
      }
      await store(name, a.mimetype || 'application/octet-stream', a.buffer, 'attachment');
    }
    return { files: saved, skipped };
  }

  // ───────────────────────── Phase 8 — W: Outlook agents and draft review ─────────────────────────

  /** Text-based custom agents the caller can run on an email (same list as Word). */
  @Get('outlook/agents')
  async outlookAgents(@Auth() auth: AuthContext): Promise<AddinWordAgentDTO[]> {
    return this.wordAgents(auth);
  }

  /**
   * Runs a text-based custom agent on the open email and its attachments' text (nothing is stored).
   * multipart: `payload` (JSON: email, task, inputs) + attachments in `files`; or JSON `{email, task, inputs, attachments: [{name, contentBase64}]}`.
   */
  @Post('outlook/agents/:id/run')
  @HttpCode(200)
  @UseInterceptors(UploadFiles())
  async runOutlookAgent(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() raw: Record<string, unknown>,
  ): Promise<AddinOutlookAgentRunDTO> {
    let json: unknown = raw;
    let attachments: Express.Multer.File[] = uploaded ?? [];
    if (typeof raw.payload === 'string') {
      try { json = JSON.parse(raw.payload); } catch { throw new BadRequestException('payload: must be JSON'); }
    } else if (Array.isArray(raw.attachments)) {
      attachments = raw.attachments.slice(0, ADDIN_MAX_ATTACHMENTS).map((a) => {
        const o = a as { name?: unknown; contentBase64?: unknown };
        return asUpload(String(o.name ?? 'attachment'), 'application/octet-stream', decodeBase64(String(o.contentBase64 ?? ''), String(o.name ?? 'attachment')));
      });
    }
    const body = parse(AddinOutlookAgentRunSchema, json);
    if (body.email.body.length > ADDIN_MAX_TEXT_CHARS) throw new BadRequestException('The email is too long');
    if (attachments.length > ADDIN_MAX_ATTACHMENTS) throw new BadRequestException(`Send at most ${ADDIN_MAX_ATTACHMENTS} attachments`);
    const { row, version, config, inputs } = await this.agentToRun(auth, id, body.inputs);

    const read: { name: string; text: string }[] = [];
    const skipped: AddinOutlookAgentRunDTO['attachmentsSkipped'] = [];
    for (const a of attachments) {
      const name = uploadName(a);
      if (a.buffer.length > ADDIN_OUTLOOK_MAX_ATTACHMENT_BYTES) { skipped.push({ name, reason: `Larger than ${Math.round(ADDIN_OUTLOOK_MAX_ATTACHMENT_BYTES / 1048576)} MB` }); continue; }
      const r = await ai().attachmentText(name, a.buffer);
      if ('text' in r) read.push({ name, text: r.text }); else skipped.push({ name, reason: r.skipped });
    }
    const resolved = await this.context(auth, {}, `${body.task}\n${body.email.subject}\n${body.email.body.slice(0, 1500)}`);
    try {
      const out = await ai().runOutlookCustomAgent({ ...this.ctx(auth), config, inputs, task: body.task, email: body.email, attachments: read, extra: resolved.extra });
      await this.audit.log(auth, 'addin.outlook_agent_run', { type: 'custom_agent', id: row.id }, { version, attachments: read.length, skipped: skipped.length, chars: body.email.body.length });
      return { agentId: row.id, agentName: config.name, version, markdown: out.markdown, passages: out.passages, attachmentsRead: read.map((r) => r.name), attachmentsSkipped: skipped };
    } catch (e) {
      this.modelFailure(e, 'run the agent');
    }
  }

  /** A first-pass review of a draft being composed (placeholders, attachments, recipients, sensitive data, commitments, tone). Read-only. */
  @AllowViewer()
  @Post('outlook/review-draft')
  @HttpCode(200)
  async reviewDraft(@Auth() auth: AuthContext, @ZBody(AddinReviewDraftSchema) body: z.infer<typeof AddinReviewDraftSchema>): Promise<AddinReviewDraftDTO> {
    const resolved = await this.context(auth, body, `${body.email.subject}\n${body.email.body.slice(0, 1500)}`);
    try {
      const out = await ai().reviewAddinDraft({ ...this.ctx(auth), email: body.email, attachmentNames: body.attachmentNames, instruction: body.instruction ?? null, extra: resolved.extra });
      await this.audit.log(auth, 'addin.review_draft', null, { issues: out.issues.length, high: out.issues.filter((i) => i.severity === 'high').length });
      return { ...out, applied: resolved.applied };
    } catch (e) {
      this.modelFailure(e, 'review the draft');
    }
  }
}
