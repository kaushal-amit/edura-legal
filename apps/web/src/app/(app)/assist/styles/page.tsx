'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Pencil, PenLine, Plus, Trash2, User, Users } from 'lucide-react';
import type { WritingStyleDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { useAssistConfig, useWritingStyles } from '@/lib/assist-p7';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { z } from 'zod';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Input, OverflowActions, PageHeader, Skeleton, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';

// Same limits as the API's CreateWritingStyleSchema.
const styleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  exampleText: z.string().trim().max(12_000),
  shared: z.boolean(),
});

/** A4 — writing styles: personal styles and (admins) shared workspace styles. */
export default function WritingStylesPage() {
  const t = useTranslations('assistP7.styles');
  const me = useMe();
  const cfg = useAssistConfig();
  const on = Boolean(cfg.data?.features.writing_styles);
  const styles = useWritingStyles(on);
  const [editing, setEditing] = useState<WritingStyleDTO | 'new' | null>(null);
  const qc = useQueryClient();
  const admin = isAdminRole(me.data?.role);
  const canCreate = me.data?.role !== 'viewer' && me.data?.role !== 'guest';

  async function remove(s: WritingStyleDTO) {
    try { await api.del(`/writing-styles/${s.id}`); await qc.invalidateQueries({ queryKey: ['writing-styles'] }); toast.success(t('deleted')); } catch (e) { toast.error(errorMessage(e)); }
  }

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={on && canCreate ? <Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> {t('new')}</Button> : undefined} />
      <div className="w-full max-w-[1040px] px-4 py-6 sm:px-8 sm:py-8">
        {cfg.data && !on && <EmptyState icon={<PenLine />} title={t('disabled')} />}
        {styles.isLoading && <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}</div>}
        {styles.isError && <ErrorState description={errorMessage(styles.error)} onRetry={() => styles.refetch()} />}
        {styles.data?.length === 0 && (
          <EmptyState
            icon={<PenLine />}
            title={t('emptyTitle')}
            description={t('emptyBody')}
            action={canCreate ? <Button variant="secondary" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> {t('new')}</Button> : undefined}
          />
        )}
        {styles.data && styles.data.length > 0 && (
          <div className="space-y-3">
            {styles.data.map((s) => (
              <Card key={s.id} className="flex items-start gap-3.5 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-fg-muted">
                  <PenLine className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 truncate text-sm font-medium text-fg" title={s.name}>{s.name}</span>
                    <Badge>{s.scope === 'workspace' ? <><Users className="h-3 w-3" /> {t('workspace')}</> : <><User className="h-3 w-3" /> {t('personal')}</>}</Badge>
                  </div>
                  <p className="mt-1.5 line-clamp-2 whitespace-pre-line text-ui leading-relaxed text-fg-muted">{s.instructions}</p>
                  {s.scope === 'workspace' && s.ownerName && <p className="mt-1.5 text-xs text-fg-subtle">{t('by', { name: s.ownerName })}</p>}
                </div>
                {s.canEdit && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="sm" variant="secondary" className="hidden sm:inline-flex" onClick={() => setEditing(s)}><Pencil className="h-3.5 w-3.5" /> {t('edit')}</Button>
                    <OverflowActions
                      size="icon-sm"
                      actions={[
                        { id: 'edit', label: t('edit'), icon: <Pencil />, onSelect: () => setEditing(s) },
                        { id: 'delete', label: t('delete'), icon: <Trash2 />, danger: true, separatorBefore: true, onSelect: () => void remove(s) },
                      ]}
                    />
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
      </div>
      {editing && <StyleDialog style={editing === 'new' ? null : editing} admin={admin} onClose={() => setEditing(null)} />}
    </div>
  );
}

function StyleDialog({ style, admin, onClose }: { style: WritingStyleDTO | null; admin: boolean; onClose: () => void }) {
  const t = useTranslations('assistP7.styles');
  const qc = useQueryClient();
  const form = useZodForm(styleSchema, {
    defaultValues: { name: style?.name ?? '', instructions: style?.instructions ?? '', exampleText: style?.exampleText ?? '', shared: style?.scope === 'workspace' },
  });

  async function save(v: z.output<typeof styleSchema>) {
    const body = { name: v.name, instructions: v.instructions, exampleText: v.exampleText || null, scope: v.shared ? 'workspace' : 'personal' };
    try {
      if (style) await api.patch(`/writing-styles/${style.id}`, body); else await api.post('/writing-styles', body);
      await qc.invalidateQueries({ queryKey: ['writing-styles'] });
      toast.success(t('saved'));
      onClose();
    } catch (e) {
      form.setError('root', { message: errorMessage(e) });
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={style ? t('editTitle') : t('newTitle')} description={t('dialogHint')}>
        <Form form={form} onSubmit={save} className="space-y-4">
          <FormField form={form} name="name" label={t('name')} required>
            {(f) => <Input autoFocus maxLength={120} {...f} />}
          </FormField>
          <FormField form={form} name="instructions" label={t('instructions')} hint={t('instructionsHint')} required>
            {(f) => <Textarea rows={5} maxLength={4000} {...f} />}
          </FormField>
          <FormField form={form} name="exampleText" label={t('example')} hint={t('exampleHint')}>
            {(f) => <Textarea rows={5} maxLength={12000} {...f} />}
          </FormField>
          {admin && (
            <label className="flex cursor-pointer items-center gap-2 text-ui text-fg">
              <Checkbox checked={form.watch('shared')} onCheckedChange={(v) => form.setValue('shared', v === true, { shouldDirty: true })} /> {t('shareWorkspace')}
            </label>
          )}
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <SubmitButton form={form}>{t('save')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
