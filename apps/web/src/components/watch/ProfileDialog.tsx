'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { WatchDigest, WatchFeedDTO, WatchProfileDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useProjects } from '@/lib/hooks'; // Phase 8 - H
import { errMsg } from './shared';

const DIGESTS: WatchDigest[] = ['off', 'daily', 'weekly'];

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
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [feedIds, setFeedIds] = useState<string[]>([]);
  const [digest, setDigest] = useState<WatchDigest>('daily');
  const [gapProjectIds, setGapProjectIds] = useState<string[]>([]); // Phase 8 - H
  const projects = useProjects(open);

  useEffect(() => {
    if (!open) return;
    setName(profile?.name ?? '');
    setDescription(profile?.description ?? '');
    setDigest(profile?.digest ?? 'daily');
    setGapProjectIds(profile?.gapProjectIds ?? []);
    // New profiles start with the built-in feeds ticked.
    setFeedIds(profile?.feedIds ?? feeds.filter((f) => f.system).map((f) => f.id));
  }, [open, profile, feeds]);

  const valid = name.trim().length > 0 && description.trim().length >= 3 && feedIds.length > 0;

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim(), feedIds, digest, gapProjectIds };
      return profile
        ? api.patch<WatchProfileDTO>(`/watch/profiles/${profile.id}`, body)
        : api.post<WatchProfileDTO>('/watch/profiles', body);
    },
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['watch'] });
      toast.success(profile ? t('saved') : t('created'));
      onOpenChange(false);
      onSaved?.(p.id);
    },
    onError: (e) => toast.error(errMsg(e, t('saveFailed'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={profile ? t('editTitle') : t('newTitle')}
        description={t('description')}
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (valid && !save.isPending) save.mutate(); }}>
          <Field label={t('name')} htmlFor="watch-profile-name">
            <Input id="watch-profile-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} maxLength={120} autoFocus />
          </Field>
          <Field
            label={t('whatToTrack')}
            htmlFor="watch-profile-desc"
            hint={t('whatToTrackHint')}
          >
            <Textarea id="watch-profile-desc" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-fg-muted">{t('feeds')}</legend>
            {feeds.length === 0 && <p className="text-sm text-fg-subtle">{t('noFeeds')}</p>}
            {feeds.map((f) => {
              const checked = feedIds.includes(f.id);
              return (
                <label key={f.id} className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border px-3 py-2 hover:bg-surface-2/60">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(v) => setFeedIds((cur) => (v === true ? [...cur, f.id] : cur.filter((x) => x !== f.id)))}
                    className="mt-0.5"
                    aria-label={f.name}
                  />
                  <span className="min-w-0 text-[13px]">
                    <span className="block truncate font-medium">{f.name}</span>
                    <span className="text-xs text-fg-subtle">{f.jurisdiction || t('customFeed')} · {f.kind.replace('_', ' ')}</span>
                  </span>
                </label>
              );
            })}
            {feedIds.length === 0 && feeds.length > 0 && <p className="text-xs text-caution">{t('pickOne')}</p>}
          </fieldset>
          {/* Phase 8 - H: projects searched for gap findings on relevant items */}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-fg-muted">{t('gapProjects')}</legend>
            <p className="text-xs text-fg-subtle">{t('gapHint')}</p>
            {(projects.data ?? []).length === 0 && <p className="text-xs text-fg-subtle">{t('noProjects')}</p>}
            <div className="max-h-36 overflow-auto">
              {(projects.data ?? []).map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-2.5 px-1 py-1 text-[13px]">
                  <Checkbox checked={gapProjectIds.includes(p.id)} aria-label={p.name}
                    onCheckedChange={(v) => setGapProjectIds((cur) => (v === true ? [...cur, p.id] : cur.filter((x) => x !== p.id)))} />
                  <span className="truncate">{p.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label={t('digest')} htmlFor="watch-profile-digest">
            <Select id="watch-profile-digest" value={digest} onChange={(e) => setDigest(e.target.value as WatchDigest)}>
              {DIGESTS.map((d) => <option key={d} value={d}>{t('digestLabel.' + d)}</option>)}
            </Select>
          </Field>
          <div className="mt-1 flex justify-end gap-2">
            <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button type="submit" disabled={!valid} loading={save.isPending}>{profile ? t('saveChanges') : t('createProfile')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
