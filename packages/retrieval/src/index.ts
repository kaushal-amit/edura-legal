export type { ParsedPage, ParsedDocument, ChunkDraft, RetrievedChunk } from './types.js';
export { type Storage, type StorageRegionResolver, LocalStorage, S3Storage, getStorage, setStorageRegionResolver, describeRegionStorage, storageForRegion } from './storage.js';
export { saveUpload, readFileContent, deleteFile, validateUpload, fileExtension, workspaceDataKey, setDataKeyResolver, invalidateWorkspaceDataKey, UploadValidationError, type DataKeyResolver } from './files.js';
export { parseDocument, rowsToMarkdown, joinPages } from './parse.js';
export { chunkText, detectHeading, estimateTokens } from './chunk.js';
export { ingestFile, FileNotFoundError } from './ingest.js';
export { embedTexts, embeddingBackend, padTo, batchTexts, LOCAL_EMBEDDING_MODEL } from './embed.js';
export { hybridSearch, getFileChunks, getFileText, rrfFuse, toVectorLiteral } from './search.js';
export { reembedFile, readyFileIds } from './reembed.js';
export { activeEmbeddingTarget, targetForModel, embedWith, LOCAL_MULTILINGUAL_EMBEDDING_MODEL, type EmbeddingTarget } from './embed.js';
export { ftsVector } from './ingest.js';
// Phase 7 — C: recycle bin purge/sweep helpers
export { purgeFileById, purgeProjectById, sweepRecycleBin, sweepProjectRetention, retentionPreview, recycleDaysFor, RECYCLE_DEFAULT_DAYS as RECYCLE_DEFAULT_DAYS_RT } from './recycle.js';
// Phase 8 — I: OCR languages, vision hook, protected files, legacy formats
export { setImageDescriber, getImageDescriber, type ImageDescriber, type DescribeImageArgs, type ParseOptions } from './hooks.js';
export { PasswordError, checkProtection, type ProtectionState } from './protect.js';
export { openOcr, tessdataDir, tesseractCodes, isOcrLanguage } from './ocr.js';
export { parsePst, parsePpt, parseDoc, toPng, type PstReader } from './parse-legacy.js';
export { applyPdfMarkup } from './parse-pdf.js';
