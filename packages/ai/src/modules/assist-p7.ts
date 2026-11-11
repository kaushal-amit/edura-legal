// Phase 7 — A (Assist upgrades): feature gate, writing styles, model picker, saved source filters, help guide, translate.
// Implementation lives in packages/ai/src/assist-p7/.
export { isAssistFeatureOn, assistFeatureMap } from '../assist-p7/features.js';
export {
  loadAssistSettings, assistModelCatalog, resolveAssistModel, modelLabel, loadWritingStyle, writingStyleBlock, resolveSourceFilters,
} from '../assist-p7/settings.js';
export {
  helpDir, parseHelpArticle, loadHelpArticles, listHelpArticles, getHelpArticle, searchHelp, runHelpTurn, HELP_SYSTEM,
} from '../assist-p7/help.js';
export type { HelpArticle, HelpSection } from '../assist-p7/help.js';
export {
  translateText, translateDocx, translateParagraphs, paragraphText, replaceParagraphText, mockTranslation, TRANSLATE_SYSTEM,
} from '../assist-p7/translate.js';
export type { TranslateCtx } from '../assist-p7/translate.js';
