// Phase 11 — B2: the five tools of the hosted MCP server. Every call runs as the member the access token was
// issued to: the same access rules, ethical walls, enabled sources, feature gates, DLP and usage limits as the web
// app (Assist runs through runAssistTurn, so callLLM's usage guard and prompt filter apply). Answers are markdown
// with numbered citations that link back to Edura; each question is kept as an Edura thread the user can open.
import { HttpException, Injectable, Logger } from '@nestjs/common';
import {
  and, desc, eq, getDb, inArray, isNull, messages, or, projects, threads,
} from '@edura/db';
import {
  KNOWLEDGE_SOURCE_IDS, MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY,
  type Citation, type KnowledgeSourceId, type McpScope, type McpToolName, type SendMessageInput, type StreamEvent,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, sources } from '../common/lazy.js';
import { spaceGrantedIds, wallScreenedIds } from '../common/screening.js';
import { isAdminRole, type AuthContext } from '../common/types.js';
import { withinRate } from './mcp-auth.guard.js';
import { webOrigin } from './mcp-urls.js';
import type { McpPrincipal } from './oauth.service.js';

export interface ToolResult { content: { type: 'text'; text: string }[]; isError?: boolean; [k: string]: unknown }

const ASKS_PER_MINUTE = () => Math.max(1, Number(process.env.MCP_ASKS_PER_MINUTE ?? 20) || 20);

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

/** A tool failure the assistant should see as text (not a protocol error). */
class ToolError extends Error {}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

/** `[[c:3]]` markers → `[3]`; then a numbered source list with links back to Edura (files) or the public source. */
export function renderAnswer(content: string, citations: Citation[], threadUrl: string): string {
  const used = new Set<number>();
  const body = content.replace(/\[\[c:(\d+)\]\]/g, (_m, n: string) => { used.add(Number(n)); return `[${n}]`; }).trim();
  const web = webOrigin();
  const lines = [body || '_No answer was produced._'];
  const listed = citations.filter((c) => used.has(c.index) || !used.size).sort((a, b) => a.index - b.index);
  if (listed.length) {
    lines.push('', '**Sources**');
    for (const c of listed) {
      const t = c.target;
      const link = t.kind === 'file'
        ? `[${t.fileName}${t.page ? `, p. ${t.page}` : ''}](${web}/files/${t.fileId}${t.page ? `?page=${t.page}` : ''})`
        : `[${t.title}](${t.url}) (${t.sourceId})`;
      const quote = c.quote ? ` — "${oneLine(c.quote, 220)}"` : '';
      const check = c.verification === 'unsupported' ? ' _(not supported by the source)_' : c.verification === 'partial' ? ' _(partly supported)_' : '';
      lines.push(`${c.index}. ${link}${quote}${check}`);
    }
  }
  lines.push('', `Open in Edura: ${threadUrl}`);
  return lines.join('\n');
}

@Injectable()
export class McpToolsService {
  private readonly logger = new Logger('McpTools');
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  /** Runs one tool with scope, rate-limit and audit handling around it. */
  async call(p: McpPrincipal, tool: McpToolName, scope: McpScope, args: Record<string, unknown>, fn: () => Promise<ToolResult>): Promise<ToolResult> {
    const started = Date.now();
    let result: ToolResult;
    try {
      if (!p.scopes.includes(scope)) throw new ToolError(`This connection was not granted the ${scope} scope. Reconnect Edura and approve it.`);
      result = await fn();
    } catch (err) {
      const msg = err instanceof ToolError ? err.message
        : err instanceof HttpException ? (typeof err.getResponse() === 'object' ? String((err.getResponse() as { message?: unknown }).message ?? err.message) : err.message)
          : (err as { name?: string }).name === 'UsageLimitError' || (err as { name?: string }).name === 'PolicyBlockedError' ? (err as Error).message
            : 'Edura could not complete this request. Try again.';
      if (!(err instanceof ToolError) && !(err instanceof HttpException)) this.logger.error(`${tool} failed: ${(err as Error)?.stack ?? err}`);
      result = text(msg, true);
    }
    await this.audit.log(p.auth, 'mcp.tool_call', { type: 'mcp_grant', id: p.grant.id }, {
      tool, client: p.client.name, clientId: p.client.clientId, ok: !result.isError, ms: Date.now() - started,
      ...(typeof args.question === 'string' ? { question: args.question.slice(0, 200) } : {}),
      ...(typeof args.project_id === 'string' ? { projectId: args.project_id } : {}),
      ...(typeof args.source_id === 'string' ? { sourceId: args.source_id } : {}),
    });
    return result;
  }

  // ───────────── list tools ─────────────

  private enabledSources(auth: AuthContext) {
    const enabled = auth.workspace.settings?.enabledSources ?? [];
    return sources().listSources().filter((s) => enabled.includes(s.id) && s.configured());
  }

  listSources(p: McpPrincipal): ToolResult {
    const list = this.enabledSources(p.auth);
    if (!list.length) return text('No knowledge sources are enabled for your Edura workspace. An admin can enable them in Settings → Workspace.');
    const lines = ['Knowledge sources you can ask with `ask_source` (or include in `ask`):', ''];
    for (const s of list) lines.push(`- **${s.name}** — id \`${s.id}\`${s.jurisdiction ? ` · ${s.jurisdiction}` : ''}: ${oneLine(s.description, 200)}`);
    return text(lines.join('\n'));
  }

  /** Vault projects the member can see (same rule as the Vault list: owner, share, space grant, knowledge base; walls hide). */
  async accessibleProjects(auth: AuthContext) {
    const admin = isAdminRole(auth.role);
    const shared = await this.access.sharedPermissions(auth, 'project');
    const walled = await wallScreenedIds(auth, 'project');
    const viaSpace = admin ? new Map<string, 'view' | 'edit'>() : await spaceGrantedIds(auth, 'project');
    const visible = admin ? undefined : or(
      eq(projects.ownerId, auth.user.id),
      eq(projects.isKnowledgeBase, true),
      shared.size ? inArray(projects.id, [...shared.keys()]) : undefined,
      viaSpace.size ? inArray(projects.id, [...viaSpace.keys()]) : undefined,
    );
    const rows = await getDb().select({ id: projects.id, name: projects.name, description: projects.description, updatedAt: projects.updatedAt, isKnowledgeBase: projects.isKnowledgeBase })
      .from(projects)
      .where(and(eq(projects.workspaceId, auth.workspace.id), isNull(projects.deletedAt), visible))
      .orderBy(desc(projects.updatedAt)).limit(300);
    return rows.filter((r) => !walled.has(r.id));
  }

  async listVaults(p: McpPrincipal, query?: string): Promise<ToolResult> {
    let rows = await this.accessibleProjects(p.auth);
    const q = query?.trim().toLowerCase();
    if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q));
    if (!rows.length) return text(q ? `No Vault projects you can access match "${query}".` : 'You have no Vault projects in Edura yet.');
    const web = webOrigin();
    const lines = [`Vault projects you can access (${rows.length}). Use the id with \`ask_vault\`:`, ''];
    for (const r of rows.slice(0, 100)) {
      lines.push(`- **${r.name}**${r.isKnowledgeBase ? ' (knowledge base)' : ''} — id \`${r.id}\` · updated ${r.updatedAt.toISOString().slice(0, 10)} · ${web}/vault/${r.id}${r.description ? `\n  ${oneLine(r.description, 160)}` : ''}`);
    }
    if (rows.length > 100) lines.push('', `…and ${rows.length - 100} more. Pass \`query\` to narrow the list.`);
    return text(lines.join('\n'));
  }

  // ───────────── ask tools ─────────────

  private async assertCanAsk(p: McpPrincipal): Promise<void> {
    if (p.auth.role === 'viewer') throw new ToolError('Your Edura role is read-only (viewer), so you cannot ask questions. Ask an admin for member access.');
    const rate = await withinRate(`ask:${p.auth.user.id}`, ASKS_PER_MINUTE());
    if (!rate.ok) throw new ToolError(`Too many questions in the last minute. Try again in ${rate.retryAfter} seconds.`);
    // Phase 11 — B1 plans and billing: refuse up front when the workspace is suspended or out of credits, so no
    // empty thread is created. (Every model call is also checked by callLLM's usage guard: usage limits + credits.)
    const creditGuard = (ai() as unknown as { creditGuard?: (c: Record<string, unknown>) => Promise<void> }).creditGuard;
    if (creditGuard) {
      try {
        await creditGuard({ workspaceId: p.auth.workspace.id, userId: p.auth.user.id, feature: 'assist', tier: 'standard', task: 'assist' });
      } catch (err) {
        if (err instanceof Error && /UsageLimitError|CreditLimitError|BillingSuspendedError/.test(err.name + ' ' + err.constructor.name)) throw new ToolError(err.message);
        this.logger.warn(`credit check skipped: ${(err as Error).message}`);
      }
    }
  }

  async ask(p: McpPrincipal, args: { question: string; vault_project_ids?: string[]; sources?: string[] }): Promise<ToolResult> {
    await this.assertCanAsk(p);
    const projectIds = [...new Set(args.vault_project_ids ?? [])];
    if (projectIds.length > MAX_PROJECTS_PER_QUERY) throw new ToolError(`At most ${MAX_PROJECTS_PER_QUERY} Vault projects per question.`);
    if (projectIds.length && !p.scopes.includes('edura.vault')) throw new ToolError('This connection was not granted Vault access (edura.vault), so it cannot search Vault projects.');
    for (const id of projectIds) await this.project(p.auth, id);
    const enabled = this.enabledSources(p.auth).map((s) => s.id);
    let chosen: KnowledgeSourceId[];
    if (args.sources) {
      const unknown = args.sources.filter((s) => !(KNOWLEDGE_SOURCE_IDS as readonly string[]).includes(s) || !enabled.includes(s as KnowledgeSourceId));
      if (unknown.length) throw new ToolError(`Not available in your workspace: ${unknown.join(', ')}. Call list_sources to see the ids you can use.`);
      chosen = [...new Set(args.sources)] as KnowledgeSourceId[];
    } else {
      // Default: every enabled public source except open web search (ask for `web` explicitly).
      chosen = enabled.filter((s) => s !== 'web');
    }
    return this.runAssist(p, args.question, { sources: chosen.slice(0, MAX_KNOWLEDGE_SOURCES_PER_QUERY), projectIds, fileIds: [] });
  }

  async askSource(p: McpPrincipal, args: { source_id: string; question: string }): Promise<ToolResult> {
    await this.assertCanAsk(p);
    const enabled = this.enabledSources(p.auth).map((s) => s.id as string);
    if (!enabled.includes(args.source_id)) throw new ToolError(`The knowledge source "${args.source_id}" is not available in your workspace. Call list_sources to see the ids you can use.`);
    return this.runAssist(p, args.question, { sources: [args.source_id as KnowledgeSourceId], projectIds: [], fileIds: [] });
  }

  async askVault(p: McpPrincipal, args: { project_id: string; question: string }): Promise<ToolResult> {
    await this.assertCanAsk(p);
    await this.project(p.auth, args.project_id);
    return this.runAssist(p, args.question, { sources: [], projectIds: [args.project_id], fileIds: [] });
  }

  /** 404-style message for unknown, deleted, unshared or walled projects alike (no existence leak). */
  private async project(auth: AuthContext, id: string): Promise<void> {
    try {
      await this.access.project(auth, id, 'view');
    } catch {
      throw new ToolError(`Vault project ${id} was not found, or you do not have access to it. Call list_vaults to see the projects you can use.`);
    }
  }

  /** One Assist turn in a new thread owned by the member, titled after the client. */
  private async runAssist(p: McpPrincipal, question: string, context: SendMessageInput['context']): Promise<ToolResult> {
    const { auth } = p;
    await this.access.assertContext(auth, context);
    const db = getDb();
    const [thread] = await db.insert(threads).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, title: oneLine(`${p.client.name}: ${question}`, 200), context,
    }).returning({ id: threads.id });
    const threadId = thread!.id;
    const [userMessage] = await db.insert(messages).values({ threadId, role: 'user', content: question, context }).returning({ id: messages.id });
    await this.audit.log(auth, 'thread.message', { type: 'thread', id: threadId }, {
      messageId: userMessage!.id, mode: 'answer', via: 'mcp', client: p.client.name,
      sources: context.sources, projectIds: context.projectIds, fileCount: 0,
    });
    let failure: string | null = null;
    const { messageId } = await ai().runAssistTurn({
      workspaceId: auth.workspace.id, userId: auth.user.id, threadId, userMessageId: userMessage!.id,
      input: { content: question, context, mode: 'answer' },
      emit: (e: StreamEvent) => { if (e.type === 'error') failure = e.message; },
    });
    await db.update(threads).set({ updatedAt: new Date() }).where(eq(threads.id, threadId));
    const [m] = await db.select().from(messages).where(eq(messages.id, messageId)).limit(1);
    const threadUrl = `${webOrigin()}/t/${threadId}`;
    if (!m || (!m.content.trim() && failure)) return text(`${failure ?? 'The assistant could not answer.'}\n\nOpen in Edura: ${threadUrl}`, true);
    const content = m.outputKind === 'draft' && m.draft ? `${m.content}\n\n${m.draft}` : m.content;
    return text(renderAnswer(content, m.citations ?? [], threadUrl));
  }
}
