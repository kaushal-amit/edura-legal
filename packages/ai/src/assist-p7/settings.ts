import { and, assistSettings, eq, getDb, sourceFilters, writingStyles } from '@edura/db';
import {
  DEFAULT_ASSIST_SETTINGS, MODEL_TIERS,
  type AssistModelDTO, type AssistSettings, type KnowledgeSourceId, type ModelTier, type SourceFilterValues, type WorkspaceSettings,
} from '@edura/shared';
import { modelFor } from '../routing.js';

/** Assist workspace settings (A5 allowed models, A6 web notice). */
export async function loadAssistSettings(workspaceId: string): Promise<AssistSettings> {
  const [row] = await getDb().select().from(assistSettings).where(eq(assistSettings.workspaceId, workspaceId)).limit(1);
  if (!row) return { ...DEFAULT_ASSIST_SETTINGS };
  return { allowedModels: row.allowedModels ?? [], webSearchNotice: row.webSearchNotice };
}

const TIER_LABEL: Record<ModelTier, string> = { deep: 'Most capable', standard: 'Balanced', fast: 'Fastest' };

/**
 * Readable label for a model id ("claude-sonnet-5-5" → "Claude Sonnet 5.5"). Bedrock ids read the same:
 * "anthropic.claude-sonnet-5-5", "global.anthropic.claude-sonnet-5-5" and inference-profile ARNs ending in one.
 */
export function modelLabel(id: string): string {
  const bare = id.slice(id.lastIndexOf('/') + 1).replace(/^(?:[a-z]{2,6}\.)?anthropic\./i, '');
  const m = bare.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/i);
  if (!m) return id;
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
  return `Claude ${family} ${m[2]}${m[3] && m[3].length <= 2 ? `.${m[3]}` : ''}`;
}

/**
 * The model catalogue for the picker: the concrete model of each tier (env MODEL_*), plus any extra ids in
 * ASSIST_EXTRA_MODELS ("id:tier,id:tier"). `allowed` = the tier is allowed by the workspace AND the admin's
 * allowed-model list is empty or names the model.
 */
export function assistModelCatalog(workspace: Pick<WorkspaceSettings, 'allowedModelTiers'>, settings: AssistSettings): AssistModelDTO[] {
  const out: AssistModelDTO[] = [];
  const seen = new Set<string>();
  const add = (id: string, tier: ModelTier) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const tierOk = workspace.allowedModelTiers.includes(tier);
    const listOk = settings.allowedModels.length === 0 || settings.allowedModels.includes(id);
    out.push({ id, tier, label: `${modelLabel(id)} · ${TIER_LABEL[tier]}`, allowed: tierOk && listOk });
  };
  for (const tier of [...MODEL_TIERS]) add(modelFor(tier), tier);
  for (const part of (process.env.ASSIST_EXTRA_MODELS ?? '').split(',')) {
    const [id, tier] = part.split(':').map((s) => s.trim());
    if (id && tier && (MODEL_TIERS as readonly string[]).includes(tier)) add(id, tier as ModelTier);
  }
  return out;
}

/** A user's model choice resolved against the catalogue; null = not allowed (caller falls back to Auto). */
export function resolveAssistModel(
  requested: string | undefined, workspace: Pick<WorkspaceSettings, 'allowedModelTiers'>, settings: AssistSettings,
): { model: string; tier: ModelTier } | null {
  if (!requested || requested === 'auto') return null;
  const hit = assistModelCatalog(workspace, settings).find((m) => m.id === requested);
  return hit?.allowed ? { model: hit.id, tier: hit.tier } : null;
}

/** A writing style the user may apply (own personal style or any workspace style). */
export async function loadWritingStyle(workspaceId: string, userId: string, styleId: string | undefined) {
  if (!styleId) return null;
  const [row] = await getDb().select().from(writingStyles)
    .where(and(eq(writingStyles.id, styleId), eq(writingStyles.workspaceId, workspaceId))).limit(1);
  if (!row || (row.scope !== 'workspace' && row.ownerId !== userId)) return null;
  return row;
}

/** System-prompt block for a writing style (applied to drafting). */
export function writingStyleBlock(style: { name: string; instructions: string; exampleText: string | null } | null): string {
  if (!style) return '';
  const lines = [
    `Writing style "${style.name}" (apply it to any drafted text: documents, emails, clauses and long answers; it changes tone and form, never the substance or the citations):`,
    style.instructions.trim(),
  ];
  if (style.exampleText?.trim()) {
    lines.push('Example of the target style (match its voice, sentence length and formatting; do not copy its content):', '<style_example>', style.exampleText.trim().slice(0, 6000), '</style_example>');
  }
  return lines.join('\n');
}

/**
 * Saved filters to apply this turn: an explicit choice per source (id, or null for none), otherwise the
 * user's default filter for that source.
 */
export async function resolveSourceFilters(
  workspaceId: string, userId: string, sources: KnowledgeSourceId[], chosen: Partial<Record<KnowledgeSourceId, string | null>> = {},
): Promise<Map<KnowledgeSourceId, { name: string; filters: SourceFilterValues }>> {
  const out = new Map<KnowledgeSourceId, { name: string; filters: SourceFilterValues }>();
  if (!sources.length) return out;
  const rows = await getDb().select().from(sourceFilters)
    .where(and(eq(sourceFilters.workspaceId, workspaceId), eq(sourceFilters.userId, userId)));
  for (const s of sources) {
    const pick = chosen[s];
    if (pick === null) continue;
    const row = pick ? rows.find((r) => r.id === pick && r.sourceId === s) : rows.find((r) => r.sourceId === s && r.isDefault);
    if (row) out.set(s, { name: row.name, filters: row.filters as SourceFilterValues });
  }
  return out;
}
