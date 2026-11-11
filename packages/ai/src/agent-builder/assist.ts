import { agentRuns, and, customAgents, eq, getDb } from '@edura/db';
import { CUSTOM_AGENT_MENTION_RE, type PlanStep, type QueryContext } from '@edura/shared';
import { audit } from '../context.js';
import { agentAccessFor, agentConfig, roleMayRun, workspaceRole } from './access.js';
import { createCustomAgentRun, normaliseAgentInputs, parsePromptInputs, resolveCustomAgentRun, stripMention } from './plan.js';

/** The @handle mentioned in a prompt (lower-cased), if any. */
export function mentionedHandle(text: string): string | null {
  const m = text.match(CUSTOM_AGENT_MENTION_RE);
  return m ? m[1]!.toLowerCase() : null;
}

export interface MentionRun {
  runId: string;
  steps: PlanStep[];
  title: string;
  markdown: string;
  handle: string;
}

/**
 * Assist @-mention: when the prompt mentions an agent the user can run, create a custom-agent run with
 * the thread's context (plus the agent's knowledge the user can read) awaiting plan approval. Returns
 * null when there is no mention or the user cannot run that agent (the turn then proceeds normally).
 */
export async function startMentionedAgentRun(a: {
  workspaceId: string; userId: string; threadId: string; content: string; context: QueryContext;
}): Promise<MentionRun | null> {
  const handle = mentionedHandle(a.content);
  if (!handle) return null;
  const [row] = await getDb().select().from(customAgents)
    .where(and(eq(customAgents.workspaceId, a.workspaceId), eq(customAgents.handle, handle), eq(customAgents.archived, false))).limit(1);
  if (!row) return null;
  const role = await workspaceRole(a.workspaceId, a.userId);
  if (!roleMayRun(role)) return null;
  const access = await agentAccessFor(row, a.userId, role);
  if (!access) return null;
  const fields = agentConfig(row).inputs;
  const rest = stripMention(a.content, handle);
  const { inputs } = normaliseAgentInputs(fields, parsePromptInputs(fields, rest));
  const created = await createCustomAgentRun({
    workspaceId: a.workspaceId, userId: a.userId, row, access, task: rest, inputs, context: a.context, threadId: a.threadId,
  });
  await audit({
    workspaceId: a.workspaceId, userId: a.userId, action: 'agent_builder.run', resourceType: 'custom_agent', resourceId: row.id,
    metadata: { runId: created.runId, version: created.version, via: 'assist_mention', threadId: a.threadId, droppedKnowledge: created.droppedKnowledge },
  });
  const title = `${created.config.name} (version ${created.version})`;
  const asks = created.steps.filter((s) => s.kind === 'ask_user').length;
  const markdown = [
    `**Custom agent: ${created.config.name}** (@${handle}, version ${created.version})`,
    '',
    created.config.description ? `${created.config.description}\n` : null,
    ...created.steps.map((s, i) => `${i + 1}. **${s.title}**${s.detail ? ` — ${s.detail}` : ''}`),
    '',
    asks ? `The agent will ask for ${asks} missing input${asks === 1 ? '' : 's'} after you approve.` : null,
    created.droppedKnowledge ? `${created.droppedKnowledge} of the agent's knowledge items are not available to you and were left out.` : null,
    'Review and edit the plan, then approve it to start the agent run.',
  ].filter((l) => l !== null).join('\n');
  return { runId: created.runId, steps: created.steps, title, markdown, handle };
}

/**
 * A run started from the Agents tab whose task @-mentions an agent the user can run becomes a run of that
 * agent (same rules as Assist). Called by the planner; returns true when the run row was converted.
 * In the worker no AccessService-backed knowledge filter is registered, so only the agent owner's own runs
 * keep the agent's project and file knowledge (see filterKnowledgeForRunner).
 */
export async function adoptMentionedAgent(run: {
  id: string; workspaceId: string; userId: string; task: string; context: QueryContext; inputs: Record<string, string> | null;
}): Promise<boolean> {
  const handle = mentionedHandle(run.task);
  if (!handle) return false;
  const [row] = await getDb().select().from(customAgents)
    .where(and(eq(customAgents.workspaceId, run.workspaceId), eq(customAgents.handle, handle), eq(customAgents.archived, false))).limit(1);
  if (!row) return false;
  const role = await workspaceRole(run.workspaceId, run.userId);
  if (!roleMayRun(role)) return false;
  const access = await agentAccessFor(row, run.userId, role);
  if (!access) return false;
  const rest = stripMention(run.task, handle);
  const r = await resolveCustomAgentRun({ workspaceId: run.workspaceId, userId: run.userId, row, access, task: rest, context: run.context });
  const { inputs } = normaliseAgentInputs(r.config.inputs, { ...parsePromptInputs(r.config.inputs, rest), ...(run.inputs ?? {}) });
  await getDb().update(agentRuns).set({ context: r.context, inputs, task: `${r.config.name}: ${r.task}`.slice(0, 20_000), updatedAt: new Date() })
    .where(eq(agentRuns.id, run.id));
  await audit({
    workspaceId: run.workspaceId, userId: run.userId, action: 'agent_builder.run', resourceType: 'custom_agent', resourceId: row.id,
    metadata: { runId: run.id, version: r.version, via: 'agents_mention', droppedKnowledge: r.droppedKnowledge },
  });
  return true;
}
