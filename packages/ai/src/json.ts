/** Extract the first JSON value (object or array) from model text, tolerating code fences and prose. */
export function extractJson<T = unknown>(text: string): T | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], text].filter((x): x is string => !!x);
  for (const c of candidates) {
    const trimmed = c.trim();
    try { return JSON.parse(trimmed) as T; } catch { /* continue */ }
    const start = trimmed.search(/[[{]/);
    if (start < 0) continue;
    const open = trimmed[start]!;
    const close = open === '{' ? '}' : ']';
    let depth = 0; let inStr = false; let esc = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(trimmed.slice(start, i + 1)) as T; } catch { break; }
        }
      }
    }
  }
  return null;
}
