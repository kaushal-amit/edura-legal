import { EMBEDDING_DIMS, loadEnv } from '@edura/db';

const VOYAGE_URL = 'https://api.voyageai.com/v1';

export function voyageKey(): string | null {
  loadEnv();
  const k = (process.env.VOYAGE_API_KEY ?? '').trim();
  return k ? k : null;
}

export function padTo(v: number[], dims = EMBEDDING_DIMS): number[] {
  if (v.length === dims) return v;
  if (v.length > dims) return v.slice(0, dims);
  const out = v.slice();
  while (out.length < dims) out.push(0);
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST to Voyage with retries on 429/5xx. */
export async function voyagePost<T>(path: string, body: unknown): Promise<T> {
  const key = voyageKey();
  if (!key) throw new Error('VOYAGE_API_KEY is not set');
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt > 0) await sleep(Math.min(16_000, 1000 * 2 ** attempt));
    let res: Response;
    try {
      res = await fetch(`${VOYAGE_URL}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      lastErr = e; // network error / timeout: retry
      continue;
    }
    if (res.ok) return (await res.json()) as T;
    const msg = await res.text().catch(() => '');
    const err = new Error(`Voyage ${path} ${res.status}: ${msg.slice(0, 300)}`);
    if (res.status !== 429 && res.status < 500) throw err;
    lastErr = err;
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Splits texts into batches bounded by count and approximate total characters. */
export function batchTexts(texts: string[], maxItems: number, maxChars: number): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let chars = 0;
  for (const t of texts) {
    if (cur.length && (cur.length >= maxItems || chars + t.length > maxChars)) {
      out.push(cur); cur = []; chars = 0;
    }
    cur.push(t); chars += t.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

// ───────────── models ─────────────

/** Default local model (English-focused, 384 dims, zero-padded to EMBEDDING_DIMS). Recorded ids are the HF ids. */
export const LOCAL_EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
/**
 * Local multilingual option (384 dims, zero-padded like the default). Selected with EMBEDDING_MODEL=multilingual-minilm.
 * The weights are downloaded on first use only; nothing is fetched until the option is enabled.
 */
export const LOCAL_MULTILINGUAL_EMBEDDING_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';

/** EMBEDDING_MODEL aliases that select a local model. */
const LOCAL_ALIASES: Record<string, string> = {
  'all-minilm': LOCAL_EMBEDDING_MODEL,
  'multilingual-minilm': LOCAL_MULTILINGUAL_EMBEDDING_MODEL,
};
const LOCAL_MODEL_IDS = new Set([LOCAL_EMBEDDING_MODEL, LOCAL_MULTILINGUAL_EMBEDDING_MODEL]);

export type EmbeddingTarget = { provider: 'voyage' | 'local'; model: string };

/**
 * The embedding model used for new work, from env: EMBEDDING_MODEL=multilingual-minilm (or a local model id)
 * selects a local model; otherwise Voyage (EMBEDDING_MODEL, default voyage-law-2) when VOYAGE_API_KEY is set;
 * otherwise the default local model. The `model` string is what gets recorded in chunks.embeddingModel.
 */
export function activeEmbeddingTarget(): EmbeddingTarget {
  loadEnv();
  const configured = (process.env.EMBEDDING_MODEL ?? '').trim();
  const local = LOCAL_ALIASES[configured] ?? (LOCAL_MODEL_IDS.has(configured) ? configured : null);
  if (local) return { provider: 'local', model: local };
  if (voyageKey()) return { provider: 'voyage', model: configured || 'voyage-law-2' };
  return { provider: 'local', model: LOCAL_EMBEDDING_MODEL };
}

/** The target for a model id recorded on a chunk or job (a local alias or HF id, else a Voyage model name). */
export function targetForModel(model: string): EmbeddingTarget {
  const local = LOCAL_ALIASES[model] ?? (LOCAL_MODEL_IDS.has(model) ? model : null);
  if (local) return { provider: 'local', model: local };
  if (!voyageKey()) throw new Error(`Embedding model ${model} needs VOYAGE_API_KEY (or use EMBEDDING_MODEL=multilingual-minilm)`);
  return { provider: 'voyage', model };
}

// ───────────── Voyage ─────────────

async function embedVoyage(texts: string[], kind: 'document' | 'query', model: string): Promise<number[][]> {
  const out: number[][] = [];
  // voyage-law-2: max 128 inputs, 120k tokens per request (~4 chars/token; stay well under).
  for (const batch of batchTexts(texts, 64, 240_000)) {
    const res = await voyagePost<{ data: { index: number; embedding: number[] }[] }>('/embeddings', {
      input: batch.map((t) => t || ' '), model, input_type: kind, truncation: true,
    });
    const sorted = [...res.data].sort((a, b) => a.index - b.index);
    for (const d of sorted) out.push(padTo(d.embedding));
  }
  return out;
}

// ───────────── local (transformers.js) ─────────────

const extractors = new Map<string, Promise<any>>();

function localExtractor(model: string): Promise<any> {
  let p = extractors.get(model);
  if (!p) {
    p = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      if (process.env.TRANSFORMERS_CACHE) env.cacheDir = process.env.TRANSFORMERS_CACHE;
      return pipeline('feature-extraction', model, { dtype: 'fp32' } as any);
    })().catch((e) => { extractors.delete(model); throw e; });
    extractors.set(model, p);
  }
  return p;
}

async function embedLocal(texts: string[], model: string): Promise<number[][]> {
  const extractor = await localExtractor(model);
  const out: number[][] = [];
  for (const batch of batchTexts(texts, 32, 64_000)) {
    const tensor = await extractor(batch.map((t) => t || ' '), { pooling: 'mean', normalize: true });
    const list = tensor.tolist() as number[][];
    for (const v of list) out.push(padTo(v));
  }
  return out;
}

// ───────────── public API ─────────────

/** Embeds texts with a specific target (used by ingest, re-embedding and query-side caching). */
export async function embedWith(target: EmbeddingTarget, texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
  if (!texts.length) return [];
  return target.provider === 'voyage'
    ? embedVoyage(texts, kind, target.model)
    : embedLocal(texts, target.model);
}

/** Embeds texts (always EMBEDDING_DIMS dims) with the active model. */
export async function embedTexts(texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
  return embedWith(activeEmbeddingTarget(), texts, kind);
}

/** Which embedding model is active (recorded in chunks.embeddingModel and file metadata). */
export function embeddingBackend(): string {
  return activeEmbeddingTarget().model;
}

/**
 * The model a chunk's vector was made with: chunks.embeddingModel, or for chunks written before Phase 6 the
 * file's metadata.embeddingModel. Search compares only vectors whose effective model is the active one.
 */
export function effectiveEmbeddingModel(chunkModel: string | null | undefined, fileMetadata: Record<string, unknown> | null | undefined): string | null {
  if (chunkModel) return chunkModel;
  const fromFile = fileMetadata?.embeddingModel;
  return typeof fromFile === 'string' && fromFile ? fromFile : null;
}
