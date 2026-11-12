'use client';
// Phase 8 — W: edits accepted in an add-in feed the Phase 7 memory store as "Remember this?" suggestions.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Brain, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import type { MemorySuggestionDTO } from '@edura/shared';
import { Button } from '@/components/ui';
import { addinApi, addinErrorMessage } from './api';

export interface AppliedEdit { original: string; replacement: string }

/**
 * Collects the edits the user applies and, a moment after the last one, reports them. The API stores a pending suggestion
 * only when a lasting preference shows (a "from now on" instruction, or the same wording swap repeated).
 */
export function useEditFeedback(host: 'word' | 'outlook', instruction: string, preset?: string | null) {
  const edits = useRef<AppliedEdit[]>([]);
  const sent = useRef(0);
  const [suggestion, setSuggestion] = useState<MemorySuggestionDTO | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ instruction, preset });
  latest.current = { instruction, preset };

  const flush = useCallback(async () => {
    if (edits.current.length === sent.current) return;
    sent.current = edits.current.length;
    try {
      const r = await addinApi.post<{ suggestion: MemorySuggestionDTO | null }>('/addin/edit-feedback', {
        host, instruction: (latest.current.instruction || latest.current.preset || 'Edit').slice(0, 4000), preset: latest.current.preset ?? null,
        edits: edits.current.slice(-50),
      });
      if (r.suggestion) setSuggestion(r.suggestion);
    } catch { /* feedback is best effort: never interrupts the edit */ }
  }, [host]);

  const record = useCallback((e: AppliedEdit) => {
    edits.current = [...edits.current, { original: e.original.slice(0, 4000), replacement: e.replacement.slice(0, 4000) }];
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 1500);
  }, [flush]);

  const reset = useCallback(() => { edits.current = []; sent.current = 0; setSuggestion(null); }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return { record, reset, suggestion, clear: () => setSuggestion(null) };
}

export function MemoryCard({ suggestion, onDone }: { suggestion: MemorySuggestionDTO; onDone(): void }) {
  const t = useTranslations('addinP8');
  const [busy, setBusy] = useState(false);

  async function answer(accept: boolean) {
    setBusy(true);
    try {
      await addinApi.post(`/memory-p7/suggestions/${suggestion.id}/${accept ? 'accept' : 'dismiss'}`, accept ? {} : undefined);
      if (accept) toast.success(t('memory.saved'));
      onDone();
    } catch (e) {
      toast.error(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="status" className="rounded-lg border border-accent/40 bg-accent-soft p-2.5 text-[12.5px]">
      <p className="flex items-center gap-1.5 font-semibold text-accent"><Brain className="h-3.5 w-3.5" aria-hidden />{t('memory.title')}</p>
      <p className="mt-1 leading-snug">{suggestion.content}</p>
      {suggestion.reason && <p className="mt-0.5 text-[11.5px] text-fg-muted">{suggestion.reason}</p>}
      <div className="mt-2 flex gap-1.5">
        <Button size="sm" onClick={() => void answer(true)} loading={busy}><Check className="h-3.5 w-3.5" />{t('memory.yes')}</Button>
        <Button size="sm" variant="ghost" onClick={() => void answer(false)} disabled={busy}><X className="h-3.5 w-3.5" />{t('memory.no')}</Button>
      </div>
    </div>
  );
}
