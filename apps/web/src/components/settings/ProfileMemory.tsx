'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Brain, Check, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react';
import type { MeDTO, MemoryDTO, ModelTier } from '@edura/shared';
import { api } from '@/lib/api';
import { useModelTierLabels } from '@/components/vault/shared';
import { errorMessage, useTheme } from '@/lib/hooks';
import { z } from 'zod';
import { Badge, Button, Card, EmptyState, ErrorState, Input, Notice, Select, SettingsCard, SettingsRow, SettingsSection, Skeleton, StatusDot, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';

/** Sub-section heading inside a settings pane: same typography as SettingsSection's header, without the card stack. */
export function SectionHeading({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h2 className="font-display text-xl text-fg">{title}</h2>
        {description && <p className="mt-1 max-w-2xl text-ui leading-relaxed text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const nameSchema = z.object({ name: z.string().trim().min(1).max(120) });

/** Inline editor for the person's own display name (PATCH /auth/me/name). */
function NameEditor({ name }: { name: string }) {
  const t = useTranslations('settingsL.profile');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const form = useZodForm(nameSchema, { defaultValues: { name } });
  const save = useMutation({
    mutationFn: (v: z.output<typeof nameSchema>) => api.patch<MeDTO>('/auth/me/name', v),
    onSuccess: (me) => { qc.setQueryData(['me'], (old: MeDTO | undefined) => (old ? { ...old, user: me.user } : me)); setEditing(false); toast.success(t('nameSaved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  if (!editing) {
    return (
      <span className="flex items-center gap-2">
        <span className="text-ui">{name}</span>
        <Button variant="ghost" size="icon-sm" aria-label={t('editName')} onClick={() => { form.reset({ name }); setEditing(true); }}><Pencil className="h-3.5 w-3.5" /></Button>
      </span>
    );
  }
  return (
    <Form form={form} onSubmit={(v) => save.mutate(v)} className="flex w-full max-w-sm flex-col gap-2">
      <FormField form={form} name="name" label={t('name')} required>
        {(f) => <Input autoFocus autoComplete="name" maxLength={120} {...f} />}
      </FormField>
      <FormRootError form={form} />
      <div className="flex gap-2">
        <SubmitButton form={form} size="sm" loading={save.isPending}>{tc('save')}</SubmitButton>
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>{tc('cancel')}</Button>
      </div>
    </Form>
  );
}

export function ProfileSection({ me }: { me: MeDTO }) {
  const t = useTranslations('settingsL.profile');
  const tierLabels = useModelTierLabels();
  const { theme, setTheme } = useTheme();
  return (
    <div className="flex flex-col gap-10">
      <SettingsSection title={t('profileTitle')} description={t('profileDescription')}>
        <SettingsCard>
          <SettingsRow label={t('name')}><NameEditor name={me.user.name} /></SettingsRow>
          <SettingsRow label={t('email')}><span className="text-ui">{me.user.email}</span></SettingsRow>
          <SettingsRow label={t('role')}><Badge className="capitalize">{t(`roles.${me.role}`)}</Badge></SettingsRow>
          <SettingsRow label={t('workspace')}><span className="text-ui">{me.workspace.name}</span></SettingsRow>
          <SettingsRow label={t('dataRegion')}><span className="text-ui">{me.workspace.region}</span></SettingsRow>
          <SettingsRow label={t('appearance')}>
            <Select value={theme} onChange={(e) => setTheme(e.target.value === 'dark' ? 'dark' : 'light')} aria-label={t('theme')} className="w-40">
              <option value="light">{t('light')}</option>
              <option value="dark">{t('dark')}</option>
            </Select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t('modelsTitle')} description={t('modelsDescription')}>
        <SettingsCard>
          {(Object.keys(tierLabels) as ModelTier[]).map((tier) => (
            <SettingsRow key={tier} label={tierLabels[tier].label} description={tierLabels[tier].assistHint}>
              <code className="rounded bg-surface-sunken px-1.5 py-0.5 text-xs">{me.models[tier]}</code>
              {me.settings.allowedModelTiers.includes(tier) ? <StatusDot tone="positive" label={t('enabled')} /> : <StatusDot tone="neutral" label={t('notEnabled')} />}
              {me.mockLlm && <Badge variant="dot" tone="caution">{t('mockResponses')}</Badge>}
              {me.llmProvider === 'bedrock' && <Badge variant="dot" tone="neutral">{t('viaBedrock')}</Badge>}
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

const CATEGORIES = [
  { id: 'drafting' }, { id: 'style' }, { id: 'jurisdiction' }, { id: 'output' }, { id: 'other' },
] as const;

export function MemorySection({ me }: { me: MeDTO }) {
  const t = useTranslations('settingsL.profile');
  const categoryLabel = (id: string) => (CATEGORIES.some((c) => c.id === id) ? t(`categories.${id}`) : id);
  const qc = useQueryClient();
  const memories = useQuery({ queryKey: ['memories'], queryFn: () => api.get<MemoryDTO[]>('/memories') });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const readOnly = me.role === 'viewer';
  const refresh = () => qc.invalidateQueries({ queryKey: ['memories'] });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/memories/${id}`),
    onSuccess: () => { toast.success(t('memoryRemoved')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <SettingsSection
      title={t('memoryTitle')}
      description={t('memoryDescription')}
      actions={!readOnly && !adding && <Button onClick={() => { setAdding(true); setEditing(null); }}><Plus className="h-4 w-4" /> {t('addMemory')}</Button>}
    >
      {!me.settings.memoryEnabled && <Notice tone="warning">{t('memoryOff')}</Notice>}
      {adding && (
        <Card className="p-4">
          <MemoryForm onDone={() => { setAdding(false); refresh(); }} onCancel={() => setAdding(false)} />
        </Card>
      )}
      {memories.isLoading && <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>}
      {memories.isError && <ErrorState title={t('memoriesLoadError')} description={errorMessage(memories.error)} onRetry={() => memories.refetch()} />}
      {memories.data?.length === 0 && !adding && (
        <Card>
          <EmptyState compact
            icon={<Brain className="h-7 w-7" />}
            title={t('emptyTitle')}
            description={t('emptyDescription')}
            action={!readOnly && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t('addMemory')}</Button>}
          />
        </Card>
      )}
      {memories.data && memories.data.length > 0 && (
        <Card>
          <ul className="divide-y divide-border">
            {memories.data.map((m) => (
              <li key={m.id} className="px-4 py-3">
                {editing === m.id ? (
                  <MemoryForm memory={m} onDone={() => { setEditing(null); refresh(); }} onCancel={() => setEditing(null)} />
                ) : (
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.content}</p>
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <Badge>{categoryLabel(m.category)}</Badge>
                        {m.source === 'suggested' && <Badge tone="accent"><Sparkles className="h-3 w-3" /> {t('suggested')}</Badge>}
                      </div>
                    </div>
                    {!readOnly && (
                      <div className="flex shrink-0 gap-0.5">
                        <Button variant="ghost" size="icon-sm" aria-label={t('editMemory')} onClick={() => { setEditing(m.id); setAdding(false); }}><Pencil className="h-3.5 w-3.5" /></Button>
                        <Button variant="ghost" size="icon-sm" aria-label={t('deleteMemory')} disabled={remove.isPending} onClick={() => remove.mutate(m.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </SettingsSection>
  );
}

const memorySchema = z.object({ content: z.string().trim().min(1).max(2000), category: z.string().min(1) });

function MemoryForm({ memory, onDone, onCancel }: { memory?: MemoryDTO; onDone: () => void; onCancel: () => void }) {
  const t = useTranslations("settingsL.profile");
  const form = useZodForm(memorySchema, { defaultValues: { content: memory?.content ?? "", category: memory?.category ?? "drafting" } });
  const content = form.watch("content");
  const save = useMutation({
    mutationFn: (body: z.output<typeof memorySchema>) => (memory ? api.patch<MemoryDTO>(`/memories/${memory.id}`, body) : api.post<MemoryDTO>("/memories", body)),
    onSuccess: () => { toast.success(memory ? t("memoryUpdated") : t("memoryAdded")); onDone(); },
    onError: (e) => form.setError("root", { message: errorMessage(e) }),
  });
  return (
    <Form form={form} onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-3">
      <FormField form={form} name="content" label={t("memoryTitle")}>
        {(f) => <Textarea autoFocus rows={3} maxLength={2000} placeholder={t("memoryPlaceholder")} {...f} />}
      </FormField>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label={t("category")} className="w-44" {...form.register("category")}>
          {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{t(`categories.${c.id}`)}</option>)}
        </Select>
        <span className="text-xs text-fg-subtle">{content.length} / 2,000</span>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}><X className="h-3.5 w-3.5" /> {t("cancel")}</Button>
          <SubmitButton form={form} size="sm"><Check className="h-3.5 w-3.5" /> {t("save")}</SubmitButton>
        </div>
      </div>
      <FormRootError form={form} />
    </Form>
  );
}
