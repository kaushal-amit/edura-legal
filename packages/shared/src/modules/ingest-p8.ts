// Phase 8 — I (ingest and PDF output): shared constants for OCR languages, password-protected uploads and redlines.

/** Languages OCR runs in (Tesseract codes), keyed by the app's two-letter language code. */
export const OCR_LANGUAGES = { en: 'eng', de: 'deu', fr: 'fra', es: 'spa', it: 'ita', pt: 'por' } as const;
export type OcrLanguage = keyof typeof OCR_LANGUAGES;

/** Error codes the API returns (HTTP 422, body.code) when a protected file needs a password. */
export const FILE_PASSWORD_ERROR_CODES = ['password_required', 'password_incorrect'] as const;
export type FilePasswordErrorCode = (typeof FILE_PASSWORD_ERROR_CODES)[number];

/** `details` of the 422 response for a password-protected upload ({ statusCode, message, details }). The password is never stored. */
export interface FilePasswordErrorDetails {
  code: FilePasswordErrorCode;
  /** The first file (by name) that needs a (correct) password. */
  fileName: string;
  /** Every file that needs a password, so the client can ask once. */
  fileNames: string[];
}

/**
 * Multipart field name that carries passwords for protected uploads: a JSON object of
 * { "<file name>": "<password>" }. Used once to read the file at upload time, never stored.
 */
export const FILE_PASSWORDS_FIELD = 'passwords';

/** Error code (409 details.code) when a redline is requested on a non-Word original without opting in to the conversion. */
export const REDLINE_NEEDS_DOCX_CODE = 'redline_requires_docx';

/** `details` of the 409 response when a redline is asked for on a non-Word original. */
export interface RedlineNeedsDocxDetails {
  code: typeof REDLINE_NEEDS_DOCX_CODE;
  /** The original's format, e.g. "pdf". */
  originalFormat: string;
}

/** What the upload parser did with a file, shown on the file's detail. Stored in files.metadata.ingestNotes. */
export interface IngestNote {
  kind: 'limited_formatting' | 'ocr_language_fallback' | 'vision_described' | 'pdf_markup' | 'pst_truncated' | 'ocr_truncated';
  message: string;
}
