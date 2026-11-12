'use client';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { WATCH_DIGESTS, type WatchFeedDTO, type WatchProfileDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent, DialogFooter, Input, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { useProjects } from '@/lib/hooks'; // Phase 8 - H
import { errMsg } from './shared';

// Mirrors CreateWatchProfileSchema.
const profileSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(3).max(2000),
  feedIds: z.array(z.string()).min(1).max(50),
  digest: z.enum(WATCH_DIGESTS),
  gapProjectIds: z.array(z.string()).max(20),
});

export function ProfileDialog({ open, onOpenChange, profile, feeds, onSaved }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = create a new profile. */
  profile: WatchProfileDTO | null;
  feeds: WatchFeedDTO[];
  onSaved?: (profileId: string) => void;
}) {
  const t = useTranslations('watchL.profile');
  const qc = useQueryClient();
  const projects = useProjects(open);
  const defaults = (): z.input<typeof profileSchema> => ({
    name: profile?.name ?? '',
    description: profile?.description ?? '',
    // New profiles start with the built-in feeds ticked.
    feedIds: profile?.feedIds ?? feeds.filter((f) => f.system).map((f) => f.id),
    digest: profile?.digest ?? 'daily',
    gapProjectIds: profile?.gapProjectIds ?? [],
  });
  const form = useZodForm(profileSchema, { defaultValues: defaults() });
  useEffect(() => { if (open) form.reset(defaults()); }, [open, profile, feeds]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (body: z.output<typeof profileSchema>) => (profile
      ? api.patch<WatchProfileDTO>(`/watch/profiles/${profile.id}`, body)
      : api.post<WatchProfileDTO>('/watch/profiles', body)),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['watch'] });
      toast.success(profile ? t('saved') : t('created'));
      onOpenChange(false);
      onSaved?.(p.id);
    },
    onError: (e) => form.setError('root', { message: errMsg(e, t('saveFailed')) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={profile ? t('editTitle') : t('newTitle')}
        description={t('description')}
      >
        <Form form={form} onSubmit={(v) => save.mutate(v)} className="flex flex-col gap-4">
          <FormField form={form} name="name" label={t('name')} required>
            {(f) => <Input {...f} placeholder={t('namePlaceholder')} maxLength={120} autoFocus />}
          </FormField>
          <FormField form={form} name="description" label={t('whatToTrack')} hint={t('whatToTrackHint')} required>
            {(f) => <Textarea {...f} rows={4} maxLength={2000} />}
          </FormField>
          <FormField form={form} name="feedIds" label={t('feeds')} required render={({ value, setValue }) => (
            <div className="flex flex-col gap-2" role="group" aria-label={t('feeds')}>
              {feeds.length === 0 && <p className="text-ui text-fg-subtle">{t('noFeeds')}</p>}
              {feeds.map((f) => (
                <label key={f.id} className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border px-3 py-2 transition-colors hover:bg-surface-2">
                  <Checkbox
                    checked={value.includes(f.id)}
                    onCheckedChange={(v) => setValue(v === true ? [...value, f.id] : value.filter((x) => x !== f.id))}
                    className="mt-0.5"
                    aria-label={f.name}
                  />
                  <span className="min-w-0 text-ui">
                    <span className="block truncate font-medium">{f.name}</span>
                    <span className="text-xs text-fg-subtle">{f.jurisdiction || t('customFeed')} · {f.kind.replace('_', ' ')}</span>
                  </span>
                </label>
              ))}
            </div>
          )} />
          {/* Phase 8 - H: projects searched for gap findings on relevant items */}
          <FormField form={form} name="gapProjectIds" label={t('gapProjects')} hint={t('gapHint')} render={({ value, setValue }) => (
            <div className="max-h-36 overflow-auto" role="group" aria-label={t('gapProjects')}>
              {(projects.data ?? []).length === 0 && <p className="text-xs text-fg-subtle">{t('noProjects')}</p>}
              {(projects.data ?? []).map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-2.5 px-1 py-1 text-ui">
                  <Checkbox checked={value.includes(p.id)} aria-label={p.name}
                    onCheckedChange={(v) => setValue(v === true ? [...value, p.id] : value.filter((x) => x !== p.id))} />
                  <span className="truncate">{p.name}</span>
                </label>
              ))}
            </div>
          )} />
          <FormField form={form} name="digest" label={t('digest')}>
            {(f) => (
              <Select {...f}>
                {WATCH_DIGESTS.map((d) => <option key={d} value={d}>{t('digestLabel.' + d)}</option>)}
              </Select>
            )}
          </FormField>
          <FormRootError form={form} />
          <DialogFooter className="mt-1">
            <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{profile ? t('saveChanges') : t('createProfile')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
