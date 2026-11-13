'use client';
// Phase 14 — M: "working in a matter". Started from a matter's "New …" buttons; while set (this tab, up to 4 hours),
// create requests carry the matter header and the API links the new item to the matter. Per tab (sessionStorage).
import { MATTER_CONTEXT_HEADER } from '@edura/shared';

const KEY = 'edura.matterContext';
const MAX_AGE = 4 * 60 * 60 * 1000;
export const MATTER_CONTEXT_EVENT = 'edura:matter-context';

export interface MatterContext { id: string; name: string; at: number }

export function getMatterContext(): MatterContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as MatterContext;
    if (!v?.id || Date.now() - v.at > MAX_AGE) { sessionStorage.removeItem(KEY); return null; }
    return v;
  } catch {
    return null;
  }
}

export function setMatterContext(ctx: { id: string; name: string } | null): void {
  try {
    if (ctx) sessionStorage.setItem(KEY, JSON.stringify({ ...ctx, at: Date.now() }));
    else sessionStorage.removeItem(KEY);
  } catch { /* storage unavailable: no auto-link */ }
  window.dispatchEvent(new CustomEvent(MATTER_CONTEXT_EVENT));
}

/** Header for a create request (empty outside a matter context). */
export function matterContextHeaders(): Record<string, string> {
  const c = getMatterContext();
  return c ? { [MATTER_CONTEXT_HEADER]: c.id } : {};
}
