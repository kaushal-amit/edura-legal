'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { PenLine, Plus, Trash2, Users } from 'lucide-react';
import type { WritingStyleDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { useAssistConfig, useWritingStyles } from '@/lib/assist-p7';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, PageHeader, Skeleton, Textarea } from '@/components/ui';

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
      <div className="mx-auto w-full max-w-[900px] px-4 py-6 sm:px-8">
        {cfg.data && !on && <EmptyState icon={<PenLine className="h-7 w-7" />} title={t('disabled')} />}
        {styles.isLoading && <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}</div>}
        {styles.data?.length === 0 && <EmptyState icon={<PenLine className="h-7 w-7" />} title={t('emptyTitle')} description={t('emptyBody')} />}
        <div className="space-y-3">
          {styles.data?.map((s) => (
            <Card key={s.id} className="flex items-start gap-3 p-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{s.name}</span>
                  <Badge tone={s.scope === 'workspace' ? 'accent' : 'neutral'}>{s.scope === 'workspace' ? <><Users className="h-3 w-3" /> {t('workspace')}</> : t('personal')}</Badge>
                </div>
                <p className="mt-1 line-clamp-2 whitespace-pre-line text-xs leading-relaxed text-fg-muted">{s.instructions}</p>
                {s.scope === 'workspace' && s.ownerName && <p className="mt-1 text-[11px] text-fg-subtle">{t('by', { name: s.ownerName })}</p>}
              </div>
              {s.canEdit && (
                <div className="flex shrink-0 gap-1">
                  <Button size="sm" variant="outline" onClick={() => setEditing(s)}>{t('edit')}</Button>
                  <Button size="icon" variant="ghost" aria-label={t('delete')} onClick={() => remove(s)}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      </div>
      {editing && <StyleDialog style={editing === 'new' ? null : editing} admin={admin} onClose={() => setEditing(null)} />}
    </div>
  );
}

function StyleDialog({ style, admin, onClose }: { style: WritingStyleDTO | null; admin: boolean; onClose: () => void }) {
  const t = useTranslations('assistP7.styles');
  const qc = useQueryClient();
  const [name, setName] = useState(style?.name ?? '');
  const [instructions, setInstructions] = useState(style?.instructions ?? '');
  const [exampleText, setExampleText] = useState(style?.exampleText ?? '');
  const [shared, setShared] = useState(style?.scope === 'workspace');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const body = { name: name.trim(), instructions: instructions.trim(), exampleText: exampleText.trim() || null, scope: shared ? 'workspace' : 'personal' };
    try {
      if (style) await api.patch(`/writing-styles/${style.id}`, body); else await api.post('/writing-styles', body);
      await qc.invalidateQueries({ queryKey: ['writing-styles'] });
      toast.success(t('saved'));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={style ? t('editTitle') : t('newTitle')} description={t('dialogHint')}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Field label={t('name')} htmlFor="ws-name"><Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
          <Field label={t('instructions')} hint={t('instructionsHint')} htmlFor="ws-ins">
            <Textarea id="ws-ins" rows={5} value={instructions} onChange={(e) => setInstructions(e.target.value)} required maxLength={4000} />
          </Field>
          <Field label={t('example')} hint={t('exampleHint')} htmlFor="ws-ex">
            <Textarea id="ws-ex" rows={5} value={exampleText} onChange={(e) => setExampleText(e.target.value)} maxLength={12000} />
          </Field>
          {admin && <label className="flex items-center gap-2 text-sm"><Checkbox checked={shared} onCheckedChange={(v) => setShared(v === true)} /> {t('shareWorkspace')}</label>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" loading={busy} disabled={!name.trim() || !instructions.trim()}>{t('save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
