import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getDb, sourceSnippets } from '@edura/db';
import type { HelpArticleDTO, ModelTier, StreamEvent } from '@edura/shared';
import { formatCitable, MarkerStreamFilter, type CitationRegistry } from '../citations.js';
import { callLLM } from '../llm/index.js';
import type { MessageParam } from '../llm/types.js';

/**
 * A8 — "Ask how to use Edura": answers come only from the in-repo help articles (apps/web/help/*.md),
 * cited like any other source (source id `help`, url `/help/<slug>`).
 */

export interface HelpSection { slug: string; articleTitle: string; heading: string; text: string }
export interface HelpArticle { slug: string; title: string; summary: string; body: string; sections: HelpSection[] }

/** apps/web/help, found from HELP_ARTICLES_DIR, the working directory or this package's location. */
export function helpDir(): string | null {
  const env = process.env.HELP_ARTICLES_DIR?.trim();
  if (env && existsSync(env)) return env;
  const starts = [process.cwd(), typeof __dirname === 'string' ? __dirname : process.cwd()];
  for (const start of starts) {
    let dir = resolve(start);
    for (let i = 0; i < 8; i++) {
      const candidate = join(dir, 'apps', 'web', 'help');
      if (existsSync(candidate)) return candidate;
      if (dir.endsWith(join('apps', 'web')) && existsSync(join(dir, 'help'))) return join(dir, 'help');
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return null;
}

export function parseHelpArticle(slug: string, md: string): HelpArticle {
  const text = md.replace(/\r\n/g, '\n').trim();
  const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? slug;
  const afterTitle = text.replace(/^#\s+.+$/m, '').trim();
  const summary = (afterTitle.split(/\n\s*\n/).find((p) => p.trim() && !p.trim().startsWith('#')) ?? '').replace(/\s+/g, ' ').trim();
  const sections: HelpSection[] = [];
  const parts = afterTitle.split(/^##\s+/m);
  const intro = parts.shift()?.trim();
  if (intro) sections.push({ slug, articleTitle: title, heading: 'Overview', text: intro });
  for (const p of parts) {
    const [head, ...rest] = p.split('\n');
    const body = rest.join('\n').trim();
    if (body) sections.push({ slug, articleTitle: title, heading: head!.trim(), text: body });
  }
  return { slug, title, summary, body: text, sections };
}

let cache: { dir: string; at: number; articles: HelpArticle[] } | null = null;

export function loadHelpArticles(): HelpArticle[] {
  const dir = helpDir();
  if (!dir) return [];
  if (cache && cache.dir === dir && Date.now() - cache.at < 60_000) return cache.articles;
  const articles = readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
    .map((f) => parseHelpArticle(f.replace(/\.md$/, ''), readFileSync(join(dir, f), 'utf8')));
  cache = { dir, at: Date.now(), articles };
  return articles;
}

export function listHelpArticles(): HelpArticleDTO[] {
  return loadHelpArticles().map((a) => ({ slug: a.slug, title: a.title, summary: a.summary }));
}

export function getHelpArticle(slug: string): HelpArticleDTO | null {
  const a = loadHelpArticles().find((x) => x.slug === slug);
  return a ? { slug: a.slug, title: a.title, summary: a.summary, body: a.body } : null;
}

const STOP = new Set(['the', 'and', 'for', 'how', 'can', 'what', 'does', 'with', 'this', 'that', 'use', 'using', 'from', 'into', 'are', 'you', 'your', 'about', 'edura', 'when', 'where', 'which', 'who', 'why', 'there', 'have', 'has', 'not', 'get', 'set']);
const terms = (s: string) => [...new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)))];

/** Keyword-ranked help sections for a question (heading and title matches count double). */
export function searchHelp(question: string, k = 4): HelpSection[] {
  const q = terms(question);
  const all = loadHelpArticles().flatMap((a) => a.sections);
  if (!all.length) return [];
  const stem = (w: string) => w.replace(/(ing|es|s|ed)$/, '');
  const qs = q.map(stem);
  const scored = all.map((s) => {
    const body = terms(s.text).map(stem);
    const head = terms(`${s.articleTitle} ${s.heading}`).map(stem);
    let score = 0;
    for (const t of qs) {
      if (head.includes(t)) score += 3;
      score += body.filter((w) => w === t).length;
    }
    return { s, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (scored.length) return scored.slice(0, k).map((x) => x.s);
  // Nothing matched: the getting-started overview is the best guide.
  return all.filter((s) => s.slug === 'getting-started').slice(0, 2);
}

export const HELP_SYSTEM = `You are Edura's in-app guide. Answer questions about how to use the Edura product (Assist, Vault, review grids, workflows, agents, drafts, translation, writing styles, settings and so on).

Rules:
- Use ONLY the help articles provided in <source> blocks. Cite each statement with [[c:n]] markers matching the cite attribute.
- If the articles do not cover the question, say so plainly and suggest the closest article. Do not invent menus, buttons or settings.
- Keep answers short and practical: numbered steps for "how do I" questions.
- This mode answers product questions only. It never gives legal advice; for a legal question, suggest turning off the help guide and asking Assist.`;

/** One help turn: retrieve help sections, register them as citable snippets, stream a cited answer. */
export async function runHelpTurn(a: {
  workspaceId: string; userId: string; question: string; history: MessageParam[]; registry: CitationRegistry;
  emit: (e: StreamEvent) => void; tier: ModelTier; model: string; signal?: AbortSignal;
}): Promise<{ content: string; steps: { tool: string; label: string; summary?: string }[]; usage: { inputTokens: number; outputTokens: number }; model: string }> {
  const label = 'Searching the help guide';
  a.emit({ type: 'tool.call', id: 'help-search', tool: 'search_help', input: { query: a.question }, label });
  const sections = searchHelp(a.question);
  const rows = sections.length
    ? await getDb().insert(sourceSnippets).values(sections.map((s) => ({
        workspaceId: a.workspaceId, sourceId: 'help', title: `${s.articleTitle} — ${s.heading}`.slice(0, 500),
        url: `/help/${s.slug}`, text: s.text, metadata: { slug: s.slug, heading: s.heading, help: true },
      }))).returning({ id: sourceSnippets.id })
    : [];
  const items = sections.map((s, i) => a.registry.addSnippet({
    snippetId: rows[i]!.id, sourceId: 'help', title: `${s.articleTitle} — ${s.heading}`, url: `/help/${s.slug}`, text: s.text,
  }));
  const summary = items.length ? `${items.length} help section${items.length === 1 ? '' : 's'}` : 'No help articles found';
  a.emit({ type: 'tool.result', id: 'help-search', summary, count: items.length });
  const steps = [{ tool: 'search_help', label, summary }];

  const material = items.length
    ? items.map((it) => formatCitable(it, 4000)).join('\n\n')
    : 'No help articles are installed on this server.';
  const prior = a.history.slice(0, -1);
  const messages: MessageParam[] = [...prior, { role: 'user', content: `${material}\n\nQuestion about using Edura: ${a.question}` }];
  while (messages.length && messages[0]!.role !== 'user') messages.shift();

  const filter = new MarkerStreamFilter((n) => a.registry.has(n));
  let content = '';
  const onText = (delta: string) => {
    const clean = filter.push(delta);
    if (clean) { content += clean; a.emit({ type: 'text.delta', text: clean }); }
  };
  const res = await callLLM({
    task: 'assist', tier: a.tier, model: a.model, system: HELP_SYSTEM, messages, maxTokens: 4000, onText, signal: a.signal,
    mock: { query: a.question, mode: 'answer' },
  }, { workspaceId: a.workspaceId, userId: a.userId, feature: 'assist_help' });
  if (!content && res.text) onText(res.text);
  const tail = filter.flush();
  if (tail) { content += tail; a.emit({ type: 'text.delta', text: tail }); }
  a.emit({ type: 'output.kind', kind: 'answer' });
  return { content: content.trim(), steps, usage: res.usage, model: res.model };
}
