'use client';
// Phase 8 — G (G16): workspace web-search domain preferences (Settings). Admins edit; everyone sees what applies to
// them (workspace + their default saved web filter).
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { DomainPrefsDTO } from '@edura/shared';
import { Button, Card, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Field } from '@/components/vault/shared';

const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);

export function DomainPrefsPanel() {
  const t = useTranslations('assistP8.domains');
  const me = useMe();
  const qc = useQueryClient();
  const admin = me.data?.role === 'owner' || me.data?.role === 'admin';
  const q = useQuery({ queryKey: ['domain-prefs'], queryFn: () => api.get<DomainPrefsDTO>('/assist/domain-prefs') });
  const [preferred, setPreferred] = useState('');
  const [blocked, setBlocked] = useState('');
  useEffect(() => {
    if (q.data) { setPreferred(q.data.workspace.preferredDomains.join('\n')); setBlocked(q.data.workspace.blockedDomains.join('\n')); }
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api.put<DomainPrefsDTO>('/assist/domain-prefs', { preferredDomains: lines(preferred), blockedDomains: lines(blocked) }),
    onSuccess: (d) => { qc.setQueryData(['domain-prefs'], d); toast.success(t('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card className="space-y-4 p-5">
      <div>
        <h3 className="text-sm font-medium">{t('title')}</h3>
        <p className="text-xs text-fg-muted">{t('description')}</p>
      </div>
      <form method="post" className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t('preferred')} hint={t('preferredHint')}>
          <Textarea value={preferred} onChange={(e) => setPreferred(e.target.value)} readOnly={!admin} className="min-h-28 font-mono text-xs" aria-label={t('preferred')} />
        </Field>
        <Field label={t('blocked')} hint={t('blockedHint')}>
          <Textarea value={blocked} onChange={(e) => setBlocked(e.target.value)} readOnly={!admin} className="min-h-28 font-mono text-xs" aria-label={t('blocked')} />
        </Field>
        {admin && <div className="flex justify-end sm:col-span-2"><Button type="submit" loading={save.isPending}>{t('save')}</Button></div>}
      </form>
      {q.data && (
        <p className="text-xs text-fg-muted">
          {t('effective', {
            preferred: q.data.effective.preferredDomains.join(', ') || '—',
            blocked: q.data.effective.blockedDomains.join(', ') || '—',
          })}
          {q.data.user.filterName ? ` ${t('fromFilter', { name: q.data.user.filterName })}` : ''}
        </p>
      )}
    </Card>
  );
}
