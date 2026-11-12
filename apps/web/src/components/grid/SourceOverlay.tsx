'use client';
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import type { Citation } from '@edura/shared';
import dynamic from 'next/dynamic';
const SourcePanel = dynamic(() => import('@/components/doc-viewer/SourcePanel').then((m) => m.SourcePanel));

/**
 * Hosts the shared SourcePanel as a right-hand overlay for pages that already use
 * their side column (review grid cell panel, agent run panel). Escape or a click on
 * the scrim closes it.
 */
export function SourceOverlay({ cite, onClose }: { cite: { citation: Citation; all: Citation[] } | null; onClose: () => void }) {
  const t = useTranslations('grid.source');
  useEffect(() => {
    if (!cite) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cite, onClose]);

  if (!cite) return null;
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-label={t('title')}>
      <button type="button" aria-label={t('close')} tabIndex={-1} onClick={onClose} className="absolute inset-0 cursor-default bg-[var(--overlay)]" />
      <div className="absolute inset-y-0 right-0 w-[min(560px,100vw)] shadow-pop">
        <SourcePanel citation={cite.citation} citations={cite.all} onClose={onClose} />
      </div>
    </div>
  );
}
