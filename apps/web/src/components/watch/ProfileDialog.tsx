'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { WatchDigest, WatchFeedDTO, WatchProfileDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errMsg } from './shared';

const DIGEST_LABEL: Record<WatchDigest, string> = { off: 'No digest', daily: 'Daily digest', weekly: 'Weekly digest' };

export function ProfileDialog({ open, onOpenChange, profile, feeds, onSaved }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = create a new profile. */
  profile: WatchProfileDTO | null;
  feeds: WatchFeedDTO[];
  onSaved?: (profileId: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [feedIds, setFeedIds] = useState<string[]>([]);
  const [digest, setDigest] = useState<WatchDigest>('daily');

  useEffect(() => {
    if (!open) return;
    setName(profile?.name ?? '');
    setDescription(profile?.description ?? '');
    setDigest(profile?.digest ?? 'daily');
    // New profiles start with the built-in feeds ticked.
    setFeedIds(profile?.feedIds ?? feeds.filter((f) => f.system).map((f) => f.id));
  }, [open, profile, feeds]);

  const valid = name.trim().length > 0 && description.trim().length >= 3 && feedIds.length > 0;

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim(), feedIds, digest };
      return profile
        ? api.patch<WatchProfileDTO>(`/watch/profiles/${profile.id}`, body)
        : api.post<WatchProfileDTO>('/watch/profiles', body);
    },
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['watch'] });
      toast.success(profile ? 'Profile saved' : 'Profile created. Matches appear as items are scored.');
      onOpenChange(false);
      onSaved?.(p.id);
    },
    onError: (e) => toast.error(errMsg(e, 'Could not save the profile')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={profile ? 'Edit profile' : 'New watch profile'}
        description="Describe what this team tracks. New items from the feeds you pick are scored against it."
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (valid && !save.isPending) save.mutate(); }}>
          <Field label="Name" htmlFor="watch-profile-name">
            <Input id="watch-profile-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="US privacy and SaaS" maxLength={120} autoFocus />
          </Field>
          <Field
            label="What to track"
            htmlFor="watch-profile-desc"
            hint="Topics, clients, practice areas, jurisdictions. Example: US privacy and data-protection rules affecting SaaS clients; FTC enforcement."
          >
            <Textarea id="watch-profile-desc" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-fg-muted">Feeds</legend>
            {feeds.length === 0 && <p className="text-sm text-fg-subtle">No feeds are available yet.</p>}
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
                    <span className="text-xs text-fg-subtle">{f.jurisdiction || 'Custom feed'} · {f.kind.replace('_', ' ')}</span>
                  </span>
                </label>
              );
            })}
            {feedIds.length === 0 && feeds.length > 0 && <p className="text-xs text-caution">Pick at least one feed.</p>}
          </fieldset>
          <Field label="Digest" htmlFor="watch-profile-digest">
            <Select id="watch-profile-digest" value={digest} onChange={(e) => setDigest(e.target.value as WatchDigest)}>
              {(Object.keys(DIGEST_LABEL) as WatchDigest[]).map((d) => <option key={d} value={d}>{DIGEST_LABEL[d]}</option>)}
            </Select>
          </Field>
          <div className="mt-1 flex justify-end gap-2">
            <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!valid} loading={save.isPending}>{profile ? 'Save changes' : 'Create profile'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
