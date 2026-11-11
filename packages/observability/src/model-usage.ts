import { modelCostUsd, modelTokens } from './metrics.js';

/** Token counts from one model call (as returned by the provider's usage object). */
export interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** USD per million tokens. Prices are never hard-coded: set them in EDURA_MODEL_PRICING_JSON. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type PricingTable = Record<string, ModelPrice>;

let cachedRaw: string | undefined;
let cachedTable: PricingTable = {};

/**
 * Reads EDURA_MODEL_PRICING_JSON, e.g. {"<model-id>":{"input":3,"output":15}} with USD per million tokens. Invalid
 * JSON is ignored (cost is then unknown and only the token counters move), so a typo never breaks a model call.
 */
export function loadPricing(raw: string | undefined = process.env.EDURA_MODEL_PRICING_JSON): PricingTable {
  if (raw === cachedRaw) return cachedTable;
  cachedRaw = raw;
  const table: PricingTable = {};
  try {
    const parsed: unknown = raw?.trim() ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [model, price] of Object.entries(parsed as Record<string, unknown>)) {
        const p = price as Partial<ModelPrice> | null;
        if (p && typeof p.input === 'number' && typeof p.output === 'number') {
          table[model] = { input: p.input, output: p.output, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite };
        }
      }
    }
  } catch {
    // Invalid JSON: no prices.
  }
  cachedTable = table;
  return table;
}

/** Estimated cost in USD, or null when the model has no configured price. */
export function estimateCostUsd(model: string, usage: ModelUsage, table: PricingTable = loadPricing()): number | null {
  const price = table[model];
  if (!price) return null;
  const perToken = (n: number | undefined, rate: number | undefined) => ((n ?? 0) * (rate ?? 0)) / 1_000_000;
  return (
    perToken(usage.inputTokens, price.input)
    + perToken(usage.outputTokens, price.output)
    + perToken(usage.cacheReadTokens, price.cacheRead ?? price.input)
    + perToken(usage.cacheWriteTokens, price.cacheWrite ?? price.input)
  );
}

/** Records one model call in the token and cost counters. Never throws; returns the estimated cost or null. */
export function recordModelUsage(args: { model: string; feature?: string; usage: ModelUsage; table?: PricingTable }): number | null {
  try {
    const feature = args.feature ?? 'unknown';
    const kinds: Array<[string, number | undefined]> = [
      ['input', args.usage.inputTokens],
      ['output', args.usage.outputTokens],
      ['cache_read', args.usage.cacheReadTokens],
      ['cache_write', args.usage.cacheWriteTokens],
    ];
    for (const [kind, n] of kinds) {
      if (n && n > 0) modelTokens.inc({ model: args.model, kind, feature }, n);
    }
    const cost = estimateCostUsd(args.model, args.usage, args.table);
    if (cost !== null && cost > 0) modelCostUsd.inc({ model: args.model, feature }, cost);
    return cost;
  } catch {
    return null;
  }
}
