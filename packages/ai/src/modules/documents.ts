// Phase 6 — Collaborative editor: AI and document-model functions. Owned by agent E (see docs/07-phase6-contracts.md).
// Implementation lives in packages/ai/src/documents/.
export {
  newYDoc, loadYDoc, encodeYDoc, fragmentOf, appendContent, yDocFromContent, replaceContent, yDocToJSON, projectText, yDocText,
  takeSnapshot, mergeStates, changeYDoc, encodeRelPos, resolveRelPos, SERVER_ORIGIN as DOCUMENT_SERVER_ORIGIN,
} from '../documents/model.js';
export { importDocumentDocx, exportDocumentDocx } from '../documents/docx.js';
export type { ImportedDocument, ImportedDocumentComment, ExportCommentInput } from '../documents/docx.js';
export {
  runDocumentAiAction, draftDocumentSection, markdownToDocNodes, mockDocumentAction, mockDocumentDraft,
  DOCUMENT_ACTION_SYSTEM, DOCUMENT_DRAFT_SYSTEM,
} from '../documents/actions.js';
export type { DocumentAiContext, DocumentDraftResult } from '../documents/actions.js';
export type { Doc as DocumentYDoc } from 'yjs';
