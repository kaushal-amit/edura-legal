'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, EyeOff, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { formatChronologyDate, type ChronologyFactDTO, type ChronologyInconsistencyDTO, type Citation } from '@edura/shared';
import { Badge, Button, Card, EmptyState, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errText, FactStatusBadge, INCONSISTENCY_META, stripMock } from './shared';

export function InconsistenciesTab({ chronologyId, items, facts, canEdit, onOpenFact, onCite }: {
  chronologyId: string; items: ChronologyInconsistencyDTO[]; facts: ChronologyFactDTO[]; canEdit: boolean;
  onOpenFact(id: string): void; onCite(c: Citation, all: Citation[]): void;
}) {
  const t = useTranslations('chronologies.inconsistencies');
  const ts = useTranslations('chronologies.shared');
  const qc = useQueryClient();
  const [status, setStatus] = useState<'open' | 'resolved' | 'dismissed' | ''>('open');
  const byId = new Map(facts.map((f) => [f.id, f]));
  const update = useMutation({
    mutationFn: (a: { id: string; status: 'open' | 'resolved' | 'dismissed' }) => api.patch<ChronologyInconsistencyDTO>(`/chronologies/${chronologyId}/inconsistencies/${a.id}`, { status: a.status }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['chronology-inconsistencies', chronologyId] }); void qc.invalidateQueries({ queryKey: ['chronology', chronologyId] }); },
    onError: (e) => toast.error(errText(e, t('updateError'))),
  });
  const shown = items.filter((i) => !status || i.status === status);
  return (
    <div className="px-4 py-5 sm:px-6 lg:px-8">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select aria-label={t('filterByStatus')} value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="w-40">
          <option value="open">{t('open')}</option><option value="resolved">{t('resolved')}</option><option value="dismissed">{t('dismissed')}</option><option value="">{t('all')}</option>
        </Select>
        <span className="text-xs text-fg-muted">{t('shownOpen', { shown: shown.length, open: items.filter((i) => i.status === 'open').length })}</span>
      </div>
      {!shown.length ? (
        <EmptyState icon={<AlertTriangle />} title={status === 'open' ? t('noOpen') : t('nothingHere')} description={t('emptyDescription')} />
      ) : (
        <ul className="space-y-4">
          {shown.map((inc) => {
            const meta = INCONSISTENCY_META[inc.kind];
            const linked = inc.factIds.map((id) => byId.get(id)).filter((f): f is ChronologyFactDTO => !!f);
            return (
              <li key={inc.id}>
                <Card className={cn('p-4', inc.status !== 'open' && 'opacity-75')}>
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <Badge variant="dot" tone={meta.tone}>{ts(`inconsistency.${meta.key}`)}</Badge>
                    {inc.origin === 'rule' && <Badge variant="outline">{t('ruleBased')}</Badge>}
                    {inc.status !== 'open' && <Badge variant="dot" tone="positive">{inc.status === 'resolved' ? t('resolved') : t('dismissed')}</Badge>}
                    {canEdit && (
                      <div className="ml-auto flex gap-1">
                        {inc.status === 'open' ? <>
                          <Button size="sm" variant="secondary" onClick={() => update.mutate({ id: inc.id, status: 'resolved' })}><Check className="h-3.5 w-3.5" />{t('resolve')}</Button>
                          <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: inc.id, status: 'dismissed' })}><EyeOff className="h-3.5 w-3.5" />{t('dismiss')}</Button>
                        </> : <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: inc.id, status: 'open' })}><RotateCcw className="h-3.5 w-3.5" />{t('reopen')}</Button>}
                      </div>
                    )}
                  </div>
                  <p className="mb-3 text-ui leading-relaxed">{stripMock(inc.explanation).text}</p>
                  <div className={cn('grid gap-3', linked.length > 1 && 'md:grid-cols-2')}>
                    {linked.map((f) => (
                      <div key={f.id} className="rounded-lg border border-border bg-surface-raised p-3">
                        <div className="mb-1 flex items-center justify-between gap-2 text-xs text-fg-muted">
                          <span className="font-medium tabular-nums text-fg">{formatChronologyDate(f.dateIso, f.datePrecision)}</span>
                          <FactStatusBadge value={f.status} />
                        </div>
                        <button type="button" onClick={() => onOpenFact(f.id)} className="text-left text-sm leading-snug hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">{stripMock(f.description).text}</button>
                        {f.citations[0] && (
                          <button type="button" onClick={() => onCite(f.citations[0]!, f.citations)} className="mt-2 block w-full border-l-2 border-accent/60 pl-2.5 text-left font-display text-xs leading-relaxed text-fg-muted hover:text-fg">
                            “{f.citations[0].quote.slice(0, 280)}{f.citations[0].quote.length > 280 ? '…' : ''}”
                            <span className="mt-0.5 block not-italic text-fg-subtle">{f.sourceFileName}</span>
                          </button>
                        )}
                      </div>
                    ))}
                    {!linked.length && <p className="text-xs text-fg-muted">{t('factsDeleted')}</p>}
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
