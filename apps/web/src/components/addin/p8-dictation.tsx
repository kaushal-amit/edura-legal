'use client';
// Phase 8 — W: dictation for the task-pane text boxes. The browser's speech service processes the audio, so the first use shows
// a one-time notice. Admins can switch dictation off with the 'dictation' feature key (agent S); until that key exists in
// the flags the button stays available.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Mic, MicOff } from 'lucide-react';
import type { FeatureFlagsDTO } from '@edura/shared';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui';
import { useDictation } from '@/components/pwa/useDictation';
import { addinApi } from './api';
import { Notice } from './ui';

const ACK_KEY = 'edura-addin-dictation-notice';

function acknowledged(): boolean {
  try { return window.localStorage.getItem(ACK_KEY) === '1'; } catch { return false; }
}

/** Is dictation allowed for this user? True until a 'dictation' flag says otherwise. */
function useDictationAllowed(): boolean {
  const flags = useQuery({
    queryKey: ['addin', 'features'], staleTime: 60_000, retry: false,
    queryFn: () => addinApi.get<FeatureFlagsDTO>('/features'),
  });
  const map = flags.data?.flags as Record<string, boolean> | undefined;
  return map?.dictation ?? true;
}

/** A mic button for a text box: `onText` receives each recognised phrase. */
export function DictationButton({ onText, className }: { onText(text: string): void; className?: string }) {
  const t = useTranslations('addinP8');
  const allowed = useDictationAllowed();
  const dictation = useDictation(onText);
  const [asking, setAsking] = useState(false);
  if (!allowed || !dictation.supported) return null;

  function toggle() {
    if (dictation.listening) { dictation.stop(); return; }
    if (!acknowledged()) { setAsking(true); return; }
    dictation.start();
  }
  function accept() {
    try { window.localStorage.setItem(ACK_KEY, '1'); } catch { /* storage unavailable: ask again next time */ }
    setAsking(false);
    dictation.start();
  }

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant={dictation.listening ? 'danger' : 'ghost'} onClick={toggle} aria-pressed={dictation.listening}
          aria-label={dictation.listening ? t('dictation.stop') : t('dictation.start')}>
          {dictation.listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
          {dictation.listening ? t('dictation.stop') : t('dictation.dictate')}
        </Button>
        {dictation.interim && <span className="min-w-0 truncate text-[11.5px] italic text-fg-subtle">{dictation.interim}</span>}
      </div>
      {asking && (
        <Notice tone="warn">
          <p>{t('dictation.notice')}</p>
          <div className="mt-1.5 flex gap-1.5">
            <Button type="button" size="sm" onClick={accept}>{t('dictation.continue')}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>{t('dictation.cancel')}</Button>
          </div>
        </Notice>
      )}
    </div>
  );
}

/** Appends a dictated phrase to a text value. */
export const appendPhrase = (current: string, phrase: string): string => (current.trim() ? `${current.replace(/\s+$/, '')} ${phrase}` : phrase);
