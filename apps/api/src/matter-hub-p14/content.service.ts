import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, contractFindings, eq, getDb, messages, researchRuns, threadDrafts } from '@edura/db';
import type { Citation, ContentRef, MatterLinkType } from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import type { AuthContext } from '../common/types.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { DocumentsService } from '../documents/documents.service.js';

export interface ResolvedContent {
  title: string;
  markdown: string;
  citations: Citation[];
  /** The linkable item this content belongs to (for matter lookup), when there is one. */
  item: { type: MatterLinkType; id: string } | null;
  /** The item's own matter field, if any. */
  nativeMatterId: string | null;
  sourceId: string;
}

/**
 * Phase 14 — M: the text of an answer, Assist draft, agent output, editor document, research memo or contract finding,
 * resolved through the owning feature's access rule (404 when the caller cannot open it) and filtered by the
 * workspace's export DLP policy.
 */
@Injectable()
export class ContentService {
  constructor(
    private readonly access: AccessService,
    private readonly contractsSvc: ContractsService,
    private readonly documentsSvc: DocumentsService,
  ) {}

  async resolve(auth: AuthContext, ref: ContentRef): Promise<ResolvedContent> {
    const raw = await this.raw(auth, ref);
    if (!raw.markdown.trim()) throw new ConflictException('There is no text to use yet');
    const what = ref.kind === 'agent_run' ? 'agent' : ref.kind === 'message' || ref.kind === 'thread_draft' ? 'thread' : ref.kind;
    return { ...raw, markdown: await ai().dlpFilterExport(auth.workspace.id, auth.user.id, raw.markdown, what) };
  }

  private async raw(auth: AuthContext, ref: ContentRef): Promise<ResolvedContent> {
    const db = getDb();
    switch (ref.kind) {
      case 'message': {
        const { thread } = await this.access.thread(auth, ref.threadId, 'view');
        const [m] = await db.select().from(messages).where(and(eq(messages.id, ref.messageId), eq(messages.threadId, thread.id))).limit(1);
        if (!m || m.role !== 'assistant') throw new NotFoundException('Message not found');
        const useDraft = ref.part === 'draft' && m.draft !== null;
        return {
          title: (useDraft ? m.draftTitle?.trim() : '') || thread.title || 'Answer', markdown: (useDraft ? m.draft : m.content) ?? '',
          citations: m.citations ?? [], item: { type: 'thread', id: thread.id }, nativeMatterId: null, sourceId: m.id,
        };
      }
      case 'thread_draft': {
        const [d] = await db.select().from(threadDrafts).where(and(eq(threadDrafts.id, ref.draftId), eq(threadDrafts.workspaceId, auth.workspace.id))).limit(1);
        if (!d) throw new NotFoundException('Draft not found');
        await this.access.thread(auth, d.threadId, 'view').catch(() => { throw new NotFoundException('Draft not found'); });
        // Citations of the answer the draft was made from, so its markers still resolve to documents.
        const [src] = d.sourceMessageId ? await db.select({ citations: messages.citations }).from(messages).where(eq(messages.id, d.sourceMessageId)).limit(1) : [];
        return {
          title: (d.layout === 'email' ? d.email?.subject : '') || d.name, markdown: d.body, citations: src?.citations ?? [],
          item: { type: 'draft', id: d.id }, nativeMatterId: null, sourceId: d.id,
        };
      }
      case 'agent_run': {
        const run = await this.access.agentRun(auth, ref.runId);
        return {
          title: run.task.split('\n')[0]!.slice(0, 160) || 'Agent output', markdown: run.output ?? '', citations: run.outputCitations ?? [],
          item: run.threadId ? { type: 'thread', id: run.threadId } : null, nativeMatterId: null, sourceId: run.id,
        };
      }
      case 'document': {
        const { doc } = await this.documentsSvc.document(auth, ref.documentId, 'view');
        return { title: doc.title, markdown: doc.contentText, citations: [], item: { type: 'document', id: doc.id }, nativeMatterId: doc.matterId, sourceId: doc.id };
      }
      case 'research': {
        const [r] = await db.select().from(researchRuns)
          .where(and(eq(researchRuns.id, ref.runId), eq(researchRuns.workspaceId, auth.workspace.id), eq(researchRuns.userId, auth.user.id))).limit(1);
        if (!r) throw new NotFoundException('Research run not found');
        return { title: r.question.slice(0, 160), markdown: r.report ?? '', citations: r.citations ?? [], item: { type: 'research', id: r.id }, nativeMatterId: null, sourceId: r.id };
      }
      case 'finding': {
        const { contract } = await this.contractsSvc.contract(auth, ref.contractId, 'view');
        const [f] = await db.select().from(contractFindings).where(and(eq(contractFindings.id, ref.findingId), eq(contractFindings.contractId, contract.id))).limit(1);
        if (!f) throw new NotFoundException('Finding not found');
        const parts = [
          `## ${f.ruleTitle}`,
          f.explanation ?? '',
          f.clauseText ? `Current wording in ${contract.title}:\n\n> ${f.clauseText.replace(/\n+/g, ' ')}` : '',
          f.suggestedRedline ? `Suggested wording:\n\n> ${f.suggestedRedline.replace(/\n+/g, ' ')}` : '',
        ];
        return {
          title: `${contract.title}: ${f.ruleTitle}`, markdown: parts.filter((p) => p.trim()).join('\n\n'), citations: f.citations ?? [],
          item: { type: 'contract', id: contract.id }, nativeMatterId: contract.matterId, sourceId: f.id,
        };
      }
      case 'content':
        return { title: ref.title, markdown: ref.markdown, citations: [], item: null, nativeMatterId: null, sourceId: '' };
    }
  }
}
