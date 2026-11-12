// Phase 8 — G: exports for the API (grids in Assist, agentic DMS search, Vault organise, suggestions, domain
// preferences, Library templates) and Improve-prompt for grid questions.
import { loadSettings } from '../context.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';

export { gridSearchTerms, scoreGridCell, searchGridCells, formatGridHits, loadGridScope, gridScopeBlock, makeGridAssistTools } from '../assist/grid-tools.js';
export {
  importDmsRefs, makeDmsAssistTools, mergeDmsResults, narrowDmsResults, normaliseDmsQueries, ownDmsConnection, parseDmsFilters,
  runDmsAgentSearch, setDmsAgentClientForTesting, toDmsAgentSearchDTO, type DmsAgentClient,
} from '../assist/dms-tools.js';
export {
  applyDomainPrefs, describeDomainPrefs, domainPrefsFor, hasDomainPrefs, loadWorkspaceDomainPrefs, mergeDomainPrefs, normaliseDomains,
  saveWorkspaceDomainPrefs, webQueryWithPrefs, type DomainPrefs,
} from '../assist-p8/domains.js';
export { loadRecentUse, rankSuggestions, recordSuggestionUse, suggestionTerms, SOURCE_KEYWORDS, type RecentUse, type SuggestionCandidate } from '../assist-p8/suggest.js';
export { assistTurnExtras } from '../assist-p8/turn.js';
export {
  applyOrganisePlan, buildAliases, heuristicOrganisePlan, loadVaultTree, proposeOrganisePlan, toOrganisePlanDTO, validateOrganiseOperations,
  type VaultTree,
} from '../agents/vault-organise.js';
export {
  deleteLibraryTemplate, findLibraryTemplate, listLibraryTemplates, loadLibraryTemplate, markLibraryTemplateUsed, saveLibraryTemplate,
  templateFormatOf, TemplateValidationError, toLibraryTemplateDTO,
} from '../library-p8.js';
export { columnLanguageLine } from '../grid-p7-core.js';

const GRID_QUESTION_SYSTEM = `You improve one column question of a legal review table. The question is asked of every document in the table separately. Rewrite it so it is specific, unambiguous and answerable from a single document: name the clause or concept, say what to return (and the format that matches the column type), and how to answer when the document is silent. Keep it to one or two sentences. Reply with the improved question only.`;

/** Improve-prompt for grid column questions (fast tier). Falls back to the original text. */
export async function improveGridQuestion(workspaceId: string, a: { prompt: string; title?: string; type?: string }): Promise<string> {
  const settings = await loadSettings(workspaceId).catch(() => null);
  const res = await callLLM({
    task: 'improve', tier: 'fast', model: modelFor('fast', settings?.allowedModelTiers), system: GRID_QUESTION_SYSTEM,
    messages: [{ role: 'user', content: `${a.title ? `Column title: ${a.title}\n` : ''}${a.type ? `Column type: ${a.type}\n` : ''}<question>\n${a.prompt}\n</question>` }],
    maxTokens: 800, mock: { query: a.prompt },
  }, { workspaceId, feature: 'improve' });
  return res.text.trim().replace(/^<question>\s*|\s*<\/question>$/g, '').replace(/^<prompt>\s*|\s*<\/prompt>$/g, '').slice(0, 4000) || a.prompt;
}
