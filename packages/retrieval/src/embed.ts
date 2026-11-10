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

async function embedVoyage(texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
  const model = process.env.EMBEDDING_MODEL || 'voyage-law-2';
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

// ───────────── local fallback (transformers.js) ─────────────

export const LOCAL_EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
let extractorP: Promise<any> | null = null;

function localExtractor(): Promise<any> {
  if (!extractorP) {
    extractorP = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      if (process.env.TRANSFORMERS_CACHE) env.cacheDir = process.env.TRANSFORMERS_CACHE;
      return pipeline('feature-extraction', LOCAL_EMBEDDING_MODEL, { dtype: 'fp32' } as any);
    })().catch((e) => { extractorP = null; throw e; });
  }
  return extractorP;
}

async function embedLocal(texts: string[]): Promise<number[][]> {
  const extractor = await localExtractor();
  const out: number[][] = [];
  for (const batch of batchTexts(texts, 32, 64_000)) {
    const tensor = await extractor(batch.map((t) => t || ' '), { pooling: 'mean', normalize: true });
    const list = tensor.tolist() as number[][];
    for (const v of list) out.push(padTo(v));
  }
  return out;
}

/** Embeds texts (always 1024 dims). Voyage voyage-law-2 when VOYAGE_API_KEY is set, else local MiniLM zero-padded. */
export async function embedTexts(texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
  if (!texts.length) return [];
  return voyageKey() ? embedVoyage(texts, kind) : embedLocal(texts);
}

/** Which embedding backend is active (recorded in chunk metadata / health). */
export function embeddingBackend(): string {
  return voyageKey() ? (process.env.EMBEDDING_MODEL || 'voyage-law-2') : LOCAL_EMBEDDING_MODEL;
}
