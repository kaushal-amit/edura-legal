// Phase 13 — L1: Ask Legal — the legal team's routes: configuration (owners and admins), analytics and the review of
// unanswered questions (the team), promoting a lawyer's answer into the approved FAQ, and requester seats.
import { BadRequestException, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import {
  and, askLegalQuestions, desc, eq, files, getDb, gte, inArray, intakeRequests, invitations, isNull, matters, memberships, playbooks,
  projects, sql, users,
} from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import {
  ASK_LEGAL_TEMPLATES, AskLegalAnalyticsQuerySchema, AskLegalConfigSchema, InviteRequestersSchema, PromoteFaqSchema,
  type AskLegalAnalyticsDTO, type AskLegalConfigDTO, type AskLegalKnowledgeOptionsDTO, type AskLegalPromoteResultDTO, type AskLegalRequestersDTO,
  type AskLegalTemplate, type AskLegalTopic,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import {
  assertRequesterSeat, configDTO, loadConfig, requestRefs, requesterSeats, saveConfig, validateConfig,
} from './ask-legal.service.js';

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

@Controller('ask-legal/admin')
export class AskLegalAdminController {
  constructor(private readonly audit: AuditService) {}

  @Get('config')
  @Roles('owner', 'admin', 'member')
  async getConfig(@Auth() auth: AuthContext): Promise<AskLegalConfigDTO> {
    const { config, updatedAt } = await loadConfig(auth.workspace.id);
    return configDTO(auth.workspace.id, config, updatedAt);
  }

  @Put('config')
  @Roles('owner', 'admin')
  async putConfig(@Auth() auth: AuthContext, @ZBody(AskLegalConfigSchema) body: z.infer<typeof AskLegalConfigSchema>): Promise<AskLegalConfigDTO> {
    const before = (await loadConfig(auth.workspace.id)).config;
    const cfg = await validateConfig(auth.workspace.id, body);
    await saveConfig(auth, cfg);
    await this.audit.log(auth, 'ask_legal.config_update', { type: 'ask_legal_config', id: auth.workspace.id }, {
      enabled: cfg.enabled, wasEnabled: before.enabled, sources: cfg.sources.length, playbooks: cfg.playbookIds.length,
      rules: cfg.routingRules.length, domains: cfg.audience.emailDomains.length, ratePerHour: cfg.ratePerHour, minCoverage: cfg.minCoverage,
    });
    const { config, updatedAt } = await loadConfig(auth.workspace.id);
    return configDTO(auth.workspace.id, config, updatedAt);
  }

  /** Projects and playbooks the team can approve. Matter projects are listed as ineligible. */
  @Get('knowledge-options')
  @Roles('owner', 'admin')
  async knowledgeOptions(@Auth() auth: AuthContext): Promise<AskLegalKnowledgeOptionsDTO> {
    const db = getDb();
    const rows = await db.select({ id: projects.id, name: projects.name, isKnowledgeBase: projects.isKnowledgeBase }).from(projects)
      .where(and(eq(projects.workspaceId, auth.workspace.id), isNull(projects.deletedAt))).orderBy(projects.name).limit(500);
    const ids = rows.map((r) => r.id);
    const linked = ids.length
      ? await db.select({ projectId: matters.projectId }).from(matters).where(and(eq(matters.workspaceId, auth.workspace.id), inArray(matters.projectId, ids)))
      : [];
    const matterLinked = new Set(linked.map((l) => l.projectId));
    const counts = ids.length
      ? await db.select({ projectId: files.projectId, n: sql<number>`count(*)::int` }).from(files)
        .where(and(inArray(files.projectId, ids), isNull(files.deletedAt))).groupBy(files.projectId)
      : [];
    const countOf = new Map(counts.map((c) => [c.projectId, c.n]));
    const pbs = await db.select({ id: playbooks.id, name: playbooks.name, published: playbooks.published }).from(playbooks)
      .where(eq(playbooks.workspaceId, auth.workspace.id)).orderBy(playbooks.name).limit(200);
    return {
      projects: rows.map((r) => ({
        id: r.id, name: r.name, isKnowledgeBase: r.isKnowledgeBase, fileCount: countOf.get(r.id) ?? 0,
        eligible: !matterLinked.has(r.id), reason: matterLinked.has(r.id) ? 'matter' as const : null,
      })),
      playbooks: pbs,
    };
  }

  /** Deflection, top topics, unanswered questions and business-user feedback for the last `days` days. */
  @Get('analytics')
  @Roles('owner', 'admin', 'member')
  async analytics(@Auth() auth: AuthContext, @ZQuery(AskLegalAnalyticsQuerySchema) q: z.infer<typeof AskLegalAnalyticsQuerySchema>): Promise<AskLegalAnalyticsDTO> {
    const db = getDb();
    const since = new Date(Date.now() - q.days * 86_400_000);
    const where = and(eq(askLegalQuestions.workspaceId, auth.workspace.id), gte(askLegalQuestions.createdAt, since));
    const [totals] = await db.select({
      total: sql<number>`count(*)::int`,
      answered: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'answered')::int`,
      routed: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'routed')::int`,
      notCovered: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'not_covered')::int`,
      blocked: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'blocked')::int`,
      sent: sql<number>`count(*) filter (where ${askLegalQuestions.intakeRequestId} is not null)::int`,
      helpful: sql<number>`count(*) filter (where ${askLegalQuestions.helpful} = true)::int`,
      notHelpful: sql<number>`count(*) filter (where ${askLegalQuestions.helpful} = false)::int`,
    }).from(askLegalQuestions).where(where);
    const templ = await db.select({ template: askLegalQuestions.template, n: sql<number>`count(*)::int` }).from(askLegalQuestions).where(where).groupBy(askLegalQuestions.template);
    const topics = await db.select({
      topic: askLegalQuestions.topic, total: sql<number>`count(*)::int`,
      answered: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'answered')::int`,
      routed: sql<number>`count(*) filter (where ${askLegalQuestions.status} <> 'answered')::int`,
    }).from(askLegalQuestions).where(where).groupBy(askLegalQuestions.topic).orderBy(desc(sql`count(*)`)).limit(10);
    const days = await db.select({
      day: sql<string>`to_char(date_trunc('day', ${askLegalQuestions.createdAt}), 'YYYY-MM-DD')`,
      answered: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'answered')::int`,
      routed: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'routed')::int`,
      notCovered: sql<number>`count(*) filter (where ${askLegalQuestions.status} = 'not_covered')::int`,
    }).from(askLegalQuestions).where(where).groupBy(sql`1`).orderBy(sql`1`);
    // Unanswered (policy questions): what the knowledge base should learn from, newest first.
    const open = await db.select().from(askLegalQuestions)
      .where(and(where, eq(askLegalQuestions.template, 'policy'), inArray(askLegalQuestions.status, ['not_covered', 'routed'])))
      .orderBy(desc(askLegalQuestions.createdAt)).limit(50);
    const refs = await requestRefs(auth.workspace.id, open.map((r) => r.intakeRequestId));
    const fb = await db.select({
      id: askLegalQuestions.id, question: askLegalQuestions.question, helpful: askLegalQuestions.helpful,
      comment: askLegalQuestions.feedbackComment, at: askLegalQuestions.feedbackAt,
    }).from(askLegalQuestions)
      .where(and(eq(askLegalQuestions.workspaceId, auth.workspace.id), gte(askLegalQuestions.createdAt, since), sql`${askLegalQuestions.helpful} is not null`))
      .orderBy(desc(askLegalQuestions.feedbackAt)).limit(30);
    const t = totals ?? { total: 0, answered: 0, routed: 0, notCovered: 0, blocked: 0, sent: 0, helpful: 0, notHelpful: 0 };
    const byTemplate = Object.fromEntries(ASK_LEGAL_TEMPLATES.map((k) => [k, 0])) as Record<AskLegalTemplate, number>;
    for (const r of templ) byTemplate[r.template] = r.n;
    return {
      days: q.days,
      total: t.total, answered: t.answered, routed: t.routed, notCovered: t.notCovered, blocked: t.blocked, sentToLegal: t.sent,
      deflectionRate: t.total ? t.answered / t.total : null,
      helpful: t.helpful, notHelpful: t.notHelpful, helpfulRate: t.helpful + t.notHelpful ? t.helpful / (t.helpful + t.notHelpful) : null,
      byTemplate,
      topTopics: topics.map((r) => ({ topic: r.topic as AskLegalTopic, total: r.total, answered: r.answered, routed: r.routed })),
      byDay: days,
      unanswered: open.map((r) => ({
        id: r.id, question: r.question, topic: r.topic, status: r.status, reason: r.reason, createdAt: iso(r.createdAt)!,
        request: r.intakeRequestId ? refs.get(r.intakeRequestId) ?? null : null, promoted: !!r.promotedAt,
      })),
      feedback: fb.map((f) => ({ id: f.id, question: f.question, helpful: f.helpful === true, comment: f.comment ?? '', createdAt: iso(f.at) ?? '' })),
      requesters: await requesterSeats(auth.workspace.id),
    };
  }

  /**
   * Promote a lawyer's answer into the approved knowledge: a Markdown FAQ entry filed in the FAQ project (ingested like any
   * upload, so the next colleague with the same question gets a cited answer). The team member must be able to see it.
   */
  @Post('questions/:id/promote')
  @Roles('owner', 'admin', 'member')
  @HttpCode(201)
  async promote(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(PromoteFaqSchema) body: z.infer<typeof PromoteFaqSchema>): Promise<AskLegalPromoteResultDTO> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Question not found');
    const db = getDb();
    const [row] = await db.select().from(askLegalQuestions)
      .where(and(eq(askLegalQuestions.id, id), eq(askLegalQuestions.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Question not found');
    const { config } = await loadConfig(auth.workspace.id);
    const projectId = body.projectId ?? config.faqProjectId ?? config.sources.find((s) => s.kind === 'faq')?.projectId ?? null;
    if (!projectId || !config.sources.some((s) => s.projectId === projectId && s.kind === 'faq')) {
      throw new BadRequestException('Choose an approved FAQ project in Settings → Intake → Ask Legal first');
    }
    const [project] = await db.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, auth.workspace.id), isNull(projects.deletedAt))).limit(1);
    if (!project) throw new BadRequestException('The FAQ project was not found');
    const title = body.question.replace(/\s+/g, ' ').replace(/[\\/:*?"<>|#]+/g, ' ').trim().slice(0, 80);
    const markdown = `# ${body.question.replace(/\s+/g, ' ').trim()}\n\n${body.answer.trim()}\n\n_Approved by the legal team (${auth.user.name}, ${new Date().toISOString().slice(0, 10)})._\n`;
    const file = await retrieval().saveUpload({
      workspaceId: auth.workspace.id, userId: auth.user.id, projectId, folderId: null, threadId: null,
      name: `FAQ - ${title}.md`, mimeType: 'text/markdown', buffer: Buffer.from(markdown, 'utf8'),
    });
    await db.update(files).set({ metadata: { ...(file.metadata ?? {}), askLegalQuestionId: row.id } }).where(eq(files.id, file.id));
    try { await enqueueIngest({ fileId: file.id }); } catch { /* the worker's sweep picks up uploaded files */ }
    await db.update(askLegalQuestions).set({ promotedFileId: file.id, promotedAt: new Date(), updatedAt: new Date() }).where(eq(askLegalQuestions.id, row.id));
    await this.audit.log(auth, 'ask_legal.promote', { type: 'ask_legal_question', id: row.id }, { fileId: file.id, projectId });
    return { fileId: file.id, projectId, name: file.name };
  }

  /** The default answer for promotion: the resolution of the linked intake request, if any. */
  @Get('questions/:id')
  @Roles('owner', 'admin', 'member')
  async question(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ id: string; question: string; resolution: string | null; draft: string | null; status: string; promoted: boolean }> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Question not found');
    const [row] = await getDb().select().from(askLegalQuestions)
      .where(and(eq(askLegalQuestions.id, id), eq(askLegalQuestions.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Question not found');
    const [req] = row.intakeRequestId
      ? await getDb().select({ resolution: intakeRequests.resolution }).from(intakeRequests).where(eq(intakeRequests.id, row.intakeRequestId)).limit(1)
      : [];
    return { id: row.id, question: row.question, resolution: req?.resolution ?? null, draft: row.draft, status: row.status, promoted: !!row.promotedAt };
  }

  // ───────────── requester seats ─────────────

  @Get('requesters')
  @Roles('owner', 'admin')
  async requesters(@Auth() auth: AuthContext): Promise<AskLegalRequestersDTO> {
    const db = getDb();
    const members = await db.select({ userId: users.id, email: users.email, name: users.name, joinedAt: memberships.createdAt }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.role, 'requester'))).orderBy(users.name).limit(1000);
    const pending = await db.select().from(invitations)
      .where(and(eq(invitations.workspaceId, auth.workspace.id), eq(invitations.role, 'requester'), isNull(invitations.acceptedAt)))
      .orderBy(desc(invitations.createdAt)).limit(1000);
    const seats = await requesterSeats(auth.workspace.id);
    return {
      members: members.map((m) => ({ ...m, joinedAt: iso(m.joinedAt)! })),
      invitations: pending.map((i) => ({ id: i.id, email: i.email, createdAt: iso(i.createdAt)! })),
      used: seats.used, cap: seats.cap,
    };
  }

  /** Invite business colleagues on free requester seats (Ask Legal only). Existing members are skipped. */
  @Post('requesters')
  @Roles('owner', 'admin')
  @HttpCode(201)
  async invite(@Auth() auth: AuthContext, @ZBody(InviteRequestersSchema) body: z.infer<typeof InviteRequestersSchema>): Promise<AskLegalRequestersDTO & { invited: number; skipped: number }> {
    const db = getDb();
    const emails = [...new Set(body.emails.map((e) => e.trim().toLowerCase()))];
    const existing = await db.select({ email: users.email }).from(users).innerJoin(memberships, eq(memberships.userId, users.id))
      .where(and(eq(memberships.workspaceId, auth.workspace.id), inArray(sql`lower(${users.email})`, emails)));
    const taken = new Set(existing.map((e) => e.email.toLowerCase()));
    const pending = await db.select({ email: invitations.email }).from(invitations)
      .where(and(eq(invitations.workspaceId, auth.workspace.id), isNull(invitations.acceptedAt), inArray(sql`lower(${invitations.email})`, emails)));
    const pendingSet = new Set(pending.map((p) => p.email.toLowerCase()));
    const fresh = emails.filter((e) => !taken.has(e) && !pendingSet.has(e));
    if (!fresh.length && !emails.some((e) => pendingSet.has(e))) throw new ConflictException('Everyone listed is already a member of this workspace');
    await assertRequesterSeat(auth.workspace.id, fresh.length);
    if (fresh.length) {
      const rows = await db.insert(invitations).values(fresh.map((email) => ({ workspaceId: auth.workspace.id, email, role: 'requester' as const, invitedBy: auth.user.id }))).returning();
      for (const r of rows) await this.audit.log(auth, 'admin.member_invite', { type: 'invitation', id: r.id }, { email: r.email, role: 'requester' });
    }
    await this.audit.log(auth, 'ask_legal.requester_invite', { type: 'workspace', id: auth.workspace.id }, { invited: fresh.length, skipped: emails.length - fresh.length });
    const list = await this.requesters(auth);
    return { ...list, invited: fresh.length, skipped: emails.length - fresh.length };
  }
}

