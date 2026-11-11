// Phase 6 — Multilingual (agent M). Message catalogues: nested objects of strings, merged over English.
export type Messages = { [key: string]: string | Messages };

/** Deep-merges a localized catalogue over the English base; keys missing in the locale keep the English text. */
export function mergeMessages(base: Messages, override: Messages): Messages {
  const out: Messages = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = out[key];
    if (typeof value === 'object' && value !== null && typeof current === 'object' && current !== null) {
      out[key] = mergeMessages(current, value);
    } else if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}
