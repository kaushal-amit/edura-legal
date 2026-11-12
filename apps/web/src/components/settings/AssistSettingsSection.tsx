'use client';
import { useEffect, useState } from 'react';
import { DomainPrefsPanel } from '@/components/assist-p8/DomainPrefsPanel';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAssistConfig } from '@/lib/assist-p7';
import { errorMessage } from '@/lib/hooks';
import { Button, Card, Checkbox, Skeleton, Switch } from '@/components/ui';

/** Phase 7 — A (admin): models members may pick (A5) and the web search notice (A6). */
export function AssistSettingsSection() {
  const t = useTranslations('assistP7.settings');
  const qc = useQueryClient();
  const cfg = useAssistConfig();
  const [allowed, setAllowed] = useState<string[]>([]);
  const [notice, setNotice] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!cfg.data) return;
    setAllowed(cfg.data.settings.allowedModels);
    setNotice(cfg.data.settings.webSearchNotice);
  }, [cfg.data]);

  if (cfg.isLoading) return <Skeleton className="h-48 w-full rounded-lg" />;
  if (!cfg.data) return <p className="text-sm text-fg-muted">{t('loadError')}</p>;
  const models = cfg.data.models;
  const all = allowed.length === 0;

  async function save() {
    setBusy(true);
    try {
      await api.put('/assist-p7/settings', { allowedModels: allowed, webSearchNotice: notice });
      await qc.invalidateQueries({ queryKey: ['assist-p7', 'config'] });
      toast.success(t('saved'));
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-xl">{t('title')}</h2>
        <p className="mt-1 text-sm text-fg-muted">{t('subtitle')}</p>
      </div>
      <Card className="space-y-3 p-5">
        <h3 className="text-sm font-medium">{t('models')}</h3>
        <p className="text-xs text-fg-muted">{t('modelsHint')}</p>
        {!cfg.data.features.model_picker && <p className="text-xs text-caution">{t('pickerOff')}</p>}
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={all} onCheckedChange={(v) => setAllowed(v === true ? [] : models.map((m) => m.id))} /> {t('allModels')}
        </label>
        <div className="space-y-1.5 pl-6">
          {models.map((m) => (
            <label key={m.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={all || allowed.includes(m.id)}
                disabled={all}
                onCheckedChange={(v) => setAllowed((a) => (v === true ? [...new Set([...a, m.id])] : a.filter((x) => x !== m.id)))}
              />
              <span>{m.label}</span>
              <span className="text-xs text-fg-subtle">{m.id}</span>
            </label>
          ))}
        </div>
      </Card>
      <Card className="flex items-start justify-between gap-4 p-5">
        <div>
          <h3 className="text-sm font-medium">{t('notice')}</h3>
          <p className="mt-1 text-xs text-fg-muted">{t('noticeHint')}</p>
        </div>
        <Switch checked={notice} onCheckedChange={setNotice} aria-label={t('notice')} />
      </Card>
      <div className="flex justify-end"><Button onClick={save} loading={busy}>{t('save')}</Button></div>
      <DomainPrefsPanel />
    </div>
  );
}
