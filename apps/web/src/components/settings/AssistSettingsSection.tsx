'use client';
import { z } from 'zod';
import { DomainPrefsPanel } from '@/components/assist-p8/DomainPrefsPanel';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAssistConfig } from '@/lib/assist-p7';
import { errorMessage } from '@/lib/hooks';
import { Card, Checkbox, ErrorState, Notice, SettingsSection, Skeleton, Switch } from '@/components/ui';
import { Form, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';

/** Phase 7 — A (admin): models members may pick (A5) and the web search notice (A6). */
const assistSchema = z.object({ allowed: z.array(z.string()), notice: z.boolean() });

export function AssistSettingsSection() {
  const t = useTranslations('assistP7.settings');
  const cfg = useAssistConfig();
  return (
    <div className="space-y-10">
      {cfg.isError
        ? <ErrorState title={t('title')} description={t('loadError')} onRetry={() => cfg.refetch()} />
        : !cfg.data ? <Skeleton className="h-48 w-full rounded-lg" /> : <AssistSettingsForm cfg={cfg.data} />}
      <DomainPrefsPanel />
    </div>
  );
}

function AssistSettingsForm({ cfg }: { cfg: NonNullable<ReturnType<typeof useAssistConfig>['data']> }) {
  const t = useTranslations('assistP7.settings');
  const qc = useQueryClient();
  const values = { allowed: cfg.settings.allowedModels, notice: cfg.settings.webSearchNotice };
  const form = useZodForm(assistSchema, { defaultValues: values });
  const allowed = form.watch('allowed');
  const notice = form.watch('notice');
  const models = cfg.models;
  const all = allowed.length === 0;
  const set = <K extends 'allowed' | 'notice'>(k: K, v: z.input<typeof assistSchema>[K]) => form.setValue(k, v as never, { shouldDirty: true });

  async function save(v: z.output<typeof assistSchema>) {
    try {
      await api.put('/assist-p7/settings', { allowedModels: v.allowed, webSearchNotice: v.notice });
      await qc.invalidateQueries({ queryKey: ['assist-p7', 'config'] });
      form.reset(v);
      toast.success(t('saved'));
    } catch (e) { form.setError('root', { message: errorMessage(e) }); }
  }

  return (
    <Form form={form} onSubmit={save}>
      <SettingsSection title={t('title')} description={t('subtitle')}>
        <Card className="space-y-3 p-5">
          <h3 className="text-sm font-semibold">{t('models')}</h3>
          <p className="text-xs text-fg-muted">{t('modelsHint')}</p>
          {!cfg.features.model_picker && <Notice tone="warning">{t('pickerOff')}</Notice>}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={all} onCheckedChange={(v) => set('allowed', v === true ? [] : models.map((m) => m.id))} /> {t('allModels')}
          </label>
          <div className="space-y-1.5 pl-6">
            {models.map((m) => (
              <label key={m.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={all || allowed.includes(m.id)}
                  disabled={all}
                  onCheckedChange={(v) => set('allowed', v === true ? [...new Set([...allowed, m.id])] : allowed.filter((x) => x !== m.id))}
                />
                <span>{m.label}</span>
                <span className="text-xs text-fg-subtle">{m.id}</span>
              </label>
            ))}
          </div>
        </Card>
        <Card className="flex items-start justify-between gap-4 p-5">
          <div>
            <h3 className="text-sm font-semibold">{t('notice')}</h3>
            <p className="mt-1 text-xs text-fg-muted">{t('noticeHint')}</p>
          </div>
          <Switch checked={notice} onCheckedChange={(v) => set('notice', v)} aria-label={t('notice')} />
        </Card>
        <FormRootError form={form} />
        <div className="flex justify-end"><SubmitButton form={form}>{t('save')}</SubmitButton></div>
      </SettingsSection>
    </Form>
  );
}
