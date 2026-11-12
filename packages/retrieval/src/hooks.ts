// Phase 8 — I: hooks that let the ingest layer call things it cannot import (the vision model lives in @edura/ai).
import type { OcrLanguage } from '@edura/shared';

export interface DescribeImageArgs {
  image: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
  /** describe: say what a chart, diagram or photo shows. transcribe: read the text of a page whose OCR was poor. */
  mode: 'describe' | 'transcribe';
  fileName: string;
  page?: number;
  workspaceId: string | null;
  signal?: AbortSignal;
}
/** Returns the model's text, or null when the image has nothing worth indexing. */
export type ImageDescriber = (a: DescribeImageArgs) => Promise<string | null>;

let describer: ImageDescriber | null = null;
export function setImageDescriber(fn: ImageDescriber | null): void { describer = fn; }
export function getImageDescriber(): ImageDescriber | null { return describer; }

/** Options for parseDocument beyond the abort signal. Nothing here is persisted. */
export interface ParseOptions {
  signal?: AbortSignal;
  /** Password for a protected PDF or Office file. Used for this call only, never stored. */
  password?: string;
  /** OCR languages (workspace or file language); English when empty. */
  languages?: OcrLanguage[];
  /** false disables OCR and vision (text extraction only). Default true. */
  ocr?: boolean;
  /** Describe images and charts with the vision model when one is registered. Default true. */
  vision?: boolean;
  workspaceId?: string | null;
  fileName?: string;
}

const envInt = (name: string, d: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : d;
};
/** Most pages OCR'd per file. */
export const ocrMaxPages = () => envInt('OCR_MAX_PAGES', 300);
/** Most images or pages sent to the vision model per file. */
export const visionMaxImages = () => envInt('INGEST_VISION_MAX_IMAGES', 12);
/** Tesseract confidence (0-100) under which a page is re-read by the vision model, when one is registered. */
export const OCR_LOW_CONFIDENCE = 55;
