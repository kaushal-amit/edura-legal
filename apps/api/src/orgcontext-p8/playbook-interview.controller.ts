import { BadGatewayException, BadRequestException, Controller, Get, HttpCode, Logger, NotFoundException, Param, Post } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { and, desc, eq, getDb, playbookBuilderSessions, playbookInterviews } from '@edura/db';
import {
  AnswerInterviewSchema, StartInterviewSchema, type BuilderMessageDTO, type BuilderRule, type InterviewDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, type AuthContext } from '../common/types.js';
import { Feature } from '../common/features.js';
import { ZBody } from '../common/zod.pipe.js';

type SessionRow = typeof playbookBuilderSessions.$inferSelect;
type InterviewRow = typeof playbookInterviews.$inferSelect;

const draftOf = (s: SessionRow) => (s.draft ?? []) as unknown as BuilderRule[];
const messagesOf = (s: SessionRow) => (s.messages ?? []) as unknown as BuilderMessageDTO[];

/**
 * Phase 8 - H1: guided-interview mode of the playbook builder. The assistant asks structured questions about positions that
 * were never written down; the answers become rules, each citing the answer it came from.
 */
@Feature('playbook_builder')
@Controller('playbook-builder/sessions/:id/interview')
export class PlaybookInterviewController {
  private readonly logger = new Logger('PlaybookInterview');

  constructor(private readonly audit: AuditService) {}

  private async session(auth: AuthContext, id: string): Promise<SessionRow> {
    assertUuid(id, 'Session');
    const [s] = await getDb().select().from(playbookBuilderSessions).where(and(
      eq(playbookBuilderSessions.id, id), eq(playbookBuilderSessions.workspaceId, auth.workspace.id), eq(playbookBuilderSessions.userId, auth.user.id),
    )).limit(1);
    if (!s) throw new NotFoundException('Builder session not found');
    if (auth.role === 'viewer' || auth.role === 'guest') throw new BadRequestException('Your role cannot create playbooks');
    return s;
  }

  private dto(r: InterviewRow): InterviewDTO {
    return { id: r.id, sessionId: r.sessionId, status: r.status, questions: r.questions ?? [], answers: r.answers ?? [] };
  }

  private async latest(sessionId: string): Promise<InterviewRow | undefined> {
    const [r] = await getDb().select().from(playbookInterviews).where(eq(playbookInterviews.sessionId, sessionId)).orderBy(desc(playbookInterviews.createdAt)).limit(1);
    return r;
  }

  private ctx(auth: AuthContext) {
    return { workspaceId: auth.workspace.id, userId: auth.user.id, allowed: auth.workspace.settings?.allowedModelTiers };
  }

  @Get()
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ interview: InterviewDTO | null }> {
    const s = await this.session(auth, id);
    const r = await this.latest(s.id);
    return { interview: r ? this.dto(r) : null };
  }

  /** Starts an interview (questions about topics the draft does not cover). An open interview is returned as it is unless new topics are asked for. */
  @Post('start')
  @HttpCode(200)
  async start(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(StartInterviewSchema) body: z.infer<typeof StartInterviewSchema>): Promise<InterviewDTO> {
    const s = await this.session(auth, id);
    const open = await this.latest(s.id);
    if (open && open.status === 'open' && !body.topics?.length) return this.dto(open);
    let questions;
    try {
      questions = await ai().generateInterviewQuestions({
        ...this.ctx(auth), contractType: s.contractType, partySide: s.partySide, draftTitles: draftOf(s).map((r) => r.title), extraTopics: body.topics,
      });
    } catch (e) {
      this.logger.error(`interview questions failed: ${(e as Error).message}`);
      throw new BadGatewayException('The assistant could not prepare the interview. Please try again.');
    }
    const [row] = await getDb().insert(playbookInterviews).values({
      workspaceId: auth.workspace.id, sessionId: s.id, userId: auth.user.id, questions,
    }).returning();
    await this.audit.log(auth, 'playbook.interview', { type: 'playbook_builder', id: s.id }, { op: 'start', questions: questions.length });
    return this.dto(row!);
  }

  /** Saves answers (merged with earlier ones). */
  @Post('answers')
  @HttpCode(200)
  async answer(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(AnswerInterviewSchema) body: z.infer<typeof AnswerInterviewSchema>): Promise<InterviewDTO> {
    const s = await this.session(auth, id);
    const r = await this.latest(s.id);
    if (!r || r.status !== 'open') throw new BadRequestException('Start an interview first');
    const known = new Set((r.questions ?? []).map((q) => q.id));
    const merged = new Map((r.answers ?? []).map((a) => [a.questionId, a.answer]));
    for (const a of body.answers) {
      if (!known.has(a.questionId)) throw new BadRequestException(`Unknown question ${a.questionId}`);
      if (a.answer.trim()) merged.set(a.questionId, a.answer.trim()); else merged.delete(a.questionId);
    }
    const [row] = await getDb().update(playbookInterviews).set({
      answers: [...merged.entries()].map(([questionId, answer]) => ({ questionId, answer })), updatedAt: new Date(),
    }).where(eq(playbookInterviews.id, r.id)).returning();
    return this.dto(row!);
  }

  /** Converts the answers to rules in the session draft. A rule with the same title is replaced; the rest are added. */
  @Post('convert')
  @HttpCode(200)
  async convert(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ interview: InterviewDTO; added: string[]; replaced: string[]; ruleCount: number }> {
    const s = await this.session(auth, id);
    const r = await this.latest(s.id);
    if (!r || r.status !== 'open') throw new BadRequestException('Start an interview first');
    if (!(r.answers ?? []).some((a) => a.answer.trim())) throw new BadRequestException('Answer at least one question first');
    const draft = draftOf(s);
    let rules: BuilderRule[];
    try {
      rules = await ai().interviewToRules({
        ...this.ctx(auth), sessionName: s.name, contractType: s.contractType, partySide: s.partySide,
        questions: r.questions ?? [], answers: r.answers ?? [], existingKeys: draft.map((d) => d.key),
      });
    } catch (e) {
      this.logger.error(`interview conversion failed: ${(e as Error).message}`);
      throw new BadGatewayException('The assistant could not turn the answers into rules. Please try again.');
    }
    const byTitle = new Map(draft.map((d, i) => [d.title.trim().toLowerCase(), i]));
    const next = [...draft];
    const added: string[] = []; const replaced: string[] = [];
    for (const rule of rules) {
      const at = byTitle.get(rule.title.trim().toLowerCase());
      if (at !== undefined) { next[at] = { ...rule, key: next[at]!.key, sources: [...rule.sources, ...(next[at]!.sources ?? [])].slice(0, 10) }; replaced.push(rule.title); }
      else { next.push(rule); added.push(rule.title); }
    }
    const now = new Date().toISOString();
    const messages: BuilderMessageDTO[] = [
      ...messagesOf(s),
      { id: randomUUID(), role: 'assistant' as const, content: `From the interview I added ${added.length} rule(s)${replaced.length ? ` and updated ${replaced.length}` : ''}. Each rule cites the answer it came from.`, changes: [...added, ...replaced], createdAt: now },
    ].slice(-200);
    await getDb().update(playbookBuilderSessions).set({
      draft: next as unknown as Record<string, unknown>[], messages: messages as unknown as Record<string, unknown>[], updatedAt: new Date(),
    }).where(eq(playbookBuilderSessions.id, s.id));
    const [row] = await getDb().update(playbookInterviews).set({ status: 'converted', updatedAt: new Date() }).where(eq(playbookInterviews.id, r.id)).returning();
    await this.audit.log(auth, 'playbook.interview', { type: 'playbook_builder', id: s.id }, { op: 'convert', added: added.length, replaced: replaced.length });
    return { interview: this.dto(row!), added, replaced, ruleCount: next.length };
  }
}
