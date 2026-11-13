'use client';
// Phase 14 — M: the matter as hub. Overview of linked work (contracts, Assist threads, drafts, documents, review grids,
// chronologies, research, Vault projects), linking existing items, starting new work inside the matter (auto-linked),
// key dates, open tasks and recent activity. Also the item-side "Add to matter" button.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  BookOpen, Briefcase, CalendarClock, FileSignature, FileText, FolderOpen, History, Link2, ListChecks, MessageSquare,
  NotebookPen, Plus, Search, Table2, Unlink, X,
} from 'lucide-react';
import {
  MATTER_LINK_TYPES,
  type ItemMatterLinkDTO, type MatterLinkCandidateDTO, type MatterLinkType, type MatterOverviewDTO, type MatterPickOptionDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { setMatterContext } from '@/lib/matter-context';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Input, Select, Skeleton } from '@/components/ui';
import { Menu, MenuItem } from '@/components/vault/shared';
import { cn } from '@/lib/utils';

const ICON: Record<MatterLinkType, typeof FileText> = {
  contract: FileSignature, thread: MessageSquare, draft: NotebookPen, document: FileText, grid: Table2,
  chronology: History, research: BookOpen, project: FolderOpen,
};

export const matterOverviewKey = (id: string) => ['matter-hub', id, 'overview'] as const;

/** "Start new work in this matter": where each kind of work is created. */
const NEW_WORK: { type: MatterLinkType; href: string }[] = [
  { type: 'thread', href: '/' },
  { type: 'contract', href: '/contracts' },
  { type: 'grid', href: '/grids' },
  { type: 'chronology', href: '/chronologies' },
  { type: 'research', href: '/research' },
  { type: 'document', href: '/documents' },
  { type: 'project', href: '/vault' },
];

export function MatterOverviewTab({ matterId, matterName }: { matterId: string; matterName: string }) {
  const t = useTranslations('matterHubP14');
  const fmt = useFormatter();
  const now = useNow({ updateInterval: 60_000 }); // an explicit "now" (next-intl warns without one)
  const router = useRouter();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: matterOverviewKey(matterId), queryFn: () => api.get<MatterOverviewDTO>(`/matters/${matterId}/overview`) });
  const [linkOpen, setLinkOpen] = useState(false);
  const [typeFilter, setTypeFilter] = useState<MatterLinkType | 'all'>('all');
  const unlink = useMutation({
    mutationFn: (i: { type: MatterLinkType; id: string }) => api.del(`/matters/${matterId}/links/${i.type}/${i.id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['matter-hub', matterId] }); toast.success(t('unlinked')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;
  const items = useMemo(() => (d?.items ?? []).filter((i) => typeFilter === 'all' || i.type === typeFilter), [d?.items, typeFilter]);
  const startNew = (href: string) => { setMatterContext({ id: matterId, name: matterName }); router.push(href); };

  if (q.isLoading) return <div className="grid gap-4 px-4 py-6 sm:px-8 lg:grid-cols-[1fr_340px]"><Skeleton className="h-72" /><Skeleton className="h-72" /></div>;
  if (q.isError || !d) return <p className="px-4 py-6 text-sm text-negative sm:px-8">{errorMessage(q.error)}</p>;

  return (
    <div className="grid gap-6 px-4 py-6 sm:px-8 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section aria-labelledby="hub-linked" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="hub-linked" className="mr-auto text-sm font-semibold">{t('linkedWork')}</h2>
          {d.canLink && (
            <>
              <Menu trigger={<Button size="sm" variant="secondary"><Plus className="h-4 w-4" />{t('startNew')}</Button>}>
                {NEW_WORK.map((w) => {
                  const Icon = ICON[w.type];
                  return <MenuItem key={w.type} icon={<Icon />} onSelect={() => startNew(w.href)}>{t(`new.${w.type}`)}</MenuItem>;
                })}
              </Menu>
              <Button size="sm" onClick={() => setLinkOpen(true)}><Link2 className="h-4 w-4" />{t('linkExisting')}</Button>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('filterType')}>
          <Button size="sm" variant={typeFilter === 'all' ? 'secondary' : 'ghost'} aria-pressed={typeFilter === 'all'} onClick={() => setTypeFilter('all')}>
            {t('all')} <span className="tabular-nums text-fg-subtle">{d.items.length}</span>
          </Button>
          {MATTER_LINK_TYPES.filter((ty) => d.counts[ty]).map((ty) => (
            <Button key={ty} size="sm" variant={typeFilter === ty ? 'secondary' : 'ghost'} aria-pressed={typeFilter === ty} onClick={() => setTypeFilter(ty)}>
              {t(`types.${ty}`)} <span className="tabular-nums text-fg-subtle">{d.counts[ty]}</span>
            </Button>
          ))}
        </div>
        {!items.length ? (
          <EmptyState icon={<Briefcase />} title={t('emptyTitle')} description={d.canLink ? t('emptyDescEdit') : t('emptyDesc')} />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {items.map((i) => {
              const Icon = ICON[i.type];
              return (
                <li key={`${i.type}:${i.id}`} className="flex items-center gap-3 px-3 py-2.5">
                  <Icon className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
                  <Link href={i.href} className="min-w-0 flex-1 rounded focus-visible:outline-offset-2">
                    <span className="block truncate text-ui font-medium hover:underline">{i.title || t('untitled')}</span>
                    <span className="block truncate text-xs text-fg-muted">
                      {[t(`types.${i.type}`), i.subtitle, i.updatedAt ? fmt.relativeTime(new Date(i.updatedAt), now) : null].filter(Boolean).join(' · ')}
                    </span>
                  </Link>
                  {i.source === 'auto' && <Badge className="hidden sm:inline-flex">{t('source.auto')}</Badge>}
                  {i.source === 'native' && <Badge className="hidden sm:inline-flex">{t('source.native')}</Badge>}
                  {i.canUnlink && (
                    <Button size="icon" variant="ghost" aria-label={t('unlinkItem', { title: i.title })} title={t('unlink')}
                      disabled={unlink.isPending} onClick={() => unlink.mutate({ type: i.type, id: i.id })}>
                      <Unlink className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="space-y-4">
        <Card className="p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><CalendarClock className="h-4 w-4 text-fg-muted" aria-hidden />{t('keyDates')}</h2>
          {!d.keyDates.length ? <p className="text-xs text-fg-muted">{t('noKeyDates')}</p> : (
            <ul className="space-y-2">
              {d.keyDates.slice(0, 8).map((k) => (
                <li key={`${k.kind}:${k.id}`} className="text-xs">
                  <Link href={k.href} className="group block">
                    <span className={cn('font-medium tabular-nums', k.overdue ? 'text-negative' : 'text-fg')}>{fmt.dateTime(new Date(k.date), { dateStyle: 'medium' })}</span>
                    {k.overdue && <span className="ml-1.5 text-negative">{t('overdue')}</span>}
                    <span className="block truncate text-fg group-hover:underline">{k.title}</span>
                    <span className="block truncate text-fg-muted">{[k.context, k.party].filter(Boolean).join(' · ')}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><ListChecks className="h-4 w-4 text-fg-muted" aria-hidden />{t('openTasks', { count: d.openTasks.length })}</h2>
          {!d.openTasks.length ? <p className="text-xs text-fg-muted">{t('noOpenTasks')}</p> : (
            <ul className="space-y-1.5">
              {d.openTasks.slice(0, 8).map((task) => (
                <li key={task.id} className="flex items-baseline gap-2 text-xs">
                  <Link href={`/matters/${matterId}?task=${task.id}`} className="min-w-0 flex-1 truncate hover:underline">{task.title}</Link>
                  {task.dueDate && <span className={cn('shrink-0 tabular-nums', task.overdue ? 'text-negative' : 'text-fg-muted')}>{fmt.dateTime(new Date(task.dueDate), { dateStyle: 'short' })}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><History className="h-4 w-4 text-fg-muted" aria-hidden />{t('timeline')}</h2>
          {!d.timeline.length ? <p className="text-xs text-fg-muted">{t('noActivity')}</p> : (
            <ol className="relative space-y-3 border-l border-border pl-4">
              {d.timeline.slice(0, 15).map((e) => (
                <li key={e.id} className="text-xs">
                  <span className="absolute -left-[3px] mt-1.5 h-1.5 w-1.5 rounded-full bg-border-strong" aria-hidden />
                  <span className="text-fg-muted">{fmt.relativeTime(new Date(e.at), now)}{e.actor ? ` · ${e.actor}` : ''}</span>
                  <span className="block text-fg">
                    {t.has(`actions.${e.action}`) ? t(`actions.${e.action}`) : e.action.replace(/[._]/g, ' ')}
                    {e.title && <>{': '}{e.href ? <Link href={e.href} className="font-medium hover:underline">{e.title}</Link> : <span className="font-medium">{e.title}</span>}</>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </aside>
      <LinkExistingDialog matterId={matterId} open={linkOpen} onOpenChange={setLinkOpen} />
    </div>
  );
}

function LinkExistingDialog({ matterId, open, onOpenChange }: { matterId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('matterHubP14');
  const fmt = useFormatter();
  const now = useNow({ updateInterval: 60_000 }); // an explicit "now" (next-intl warns without one)
  const qc = useQueryClient();
  const [type, setType] = useState<MatterLinkType>('contract');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => { const h = setTimeout(() => setSearch(text.trim()), 250); return () => clearTimeout(h); }, [text]);
  const q = useQuery({
    queryKey: ['matter-hub', matterId, 'candidates', type, search],
    queryFn: () => api.get<MatterLinkCandidateDTO[]>(`/matters/${matterId}/link-candidates?type=${type}${search ? `&q=${encodeURIComponent(search)}` : ''}`),
    enabled: open,
  });
  const link = useMutation({
    mutationFn: (c: MatterLinkCandidateDTO) => api.post(`/matters/${matterId}/links`, { type: c.type, id: c.id }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['matter-hub', matterId] }); toast.success(t('linked')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('linkTitle')} description={t('linkDescription')} className="w-[min(640px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Select aria-label={t('linkType')} className="sm:w-48" value={type} onChange={(e) => setType(e.target.value as MatterLinkType)}>
            {MATTER_LINK_TYPES.map((ty) => <option key={ty} value={ty}>{t(`types.${ty}`)}</option>)}
          </Select>
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <Input className="pl-8" placeholder={t('searchPlaceholder')} aria-label={t('searchPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
        <div className="mt-3 max-h-[50vh] overflow-y-auto rounded-lg border border-border">
          {q.isLoading ? <div className="p-3"><Skeleton className="h-24" /></div>
            : !q.data?.length ? <p className="p-4 text-center text-xs text-fg-muted">{t('noCandidates')}</p>
              : (
                <ul className="divide-y divide-border">
                  {q.data.map((c) => (
                    <li key={c.id} className="flex items-center gap-3 px-3 py-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui">{c.title || t('untitled')}</span>
                        <span className="block truncate text-xs text-fg-muted">{[c.subtitle, c.updatedAt ? fmt.relativeTime(new Date(c.updatedAt), now) : null].filter(Boolean).join(' · ')}</span>
                      </span>
                      {c.linked ? <Badge tone="positive">{t('alreadyLinked')}</Badge> : (
                        <Button size="sm" variant="secondary" disabled={link.isPending} onClick={() => link.mutate(c, { onSuccess: () => void q.refetch() })}>{t('link')}</Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Item-side "Matters": which matters an item belongs to, and adding it to another. */
export function AddToMatterButton({ type, id, className }: { type: MatterLinkType; id: string; className?: string }) {
  const t = useTranslations('matterHubP14');
  const qc = useQueryClient();
  const key = ['matter-links', type, id] as const;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const links = useQuery({ queryKey: key, queryFn: () => api.get<ItemMatterLinkDTO[]>(`/matter-links/${type}/${id}`) });
  const options = useQuery({
    queryKey: ['matter-links', 'pick', text.trim()],
    queryFn: () => api.get<MatterPickOptionDTO[]>(`/matter-links/pick-matters${text.trim() ? `?q=${encodeURIComponent(text.trim())}` : ''}`),
    enabled: open,
  });
  const add = useMutation({
    mutationFn: (matterId: string) => api.post(`/matters/${matterId}/links`, { type, id }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['matter-hub'] }); toast.success(t('linked')); setOpen(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (matterId: string) => api.del(`/matters/${matterId}/links/${type}/${id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['matter-hub'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const linked = links.data ?? [];
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {linked.map((m) => (
        <span key={m.matterId} className="inline-flex max-w-[16rem] items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-xs">
          <Briefcase className="h-3 w-3 shrink-0 text-fg-muted" aria-hidden />
          <Link href={`/matters/${m.matterId}`} className="truncate hover:underline">{m.name}</Link>
          {m.canUnlink && m.source !== 'native' && (
            <button type="button" aria-label={t('removeFromMatter', { name: m.name })} className="rounded-full p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg" onClick={() => remove.mutate(m.matterId)}>
              <X className="h-3 w-3" />
            </button>
          )}
        </span>
      ))}
      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" />{t('addToMatter')}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('addToMatter')} description={t('addToMatterDesc')} className="w-[min(520px,calc(100vw-32px))]">
          <Input placeholder={t('searchMatters')} aria-label={t('searchMatters')} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="mt-3 max-h-[50vh] overflow-y-auto rounded-lg border border-border">
            {options.isLoading ? <div className="p-3"><Skeleton className="h-20" /></div>
              : !options.data?.length ? <p className="p-4 text-center text-xs text-fg-muted">{t('noMatters')}</p>
                : (
                  <ul className="divide-y divide-border">
                    {options.data.map((m) => {
                      const already = linked.some((l) => l.matterId === m.id);
                      return (
                        <li key={m.id}>
                          <button type="button" disabled={already || add.isPending} onClick={() => add.mutate(m.id)}
                            className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-2 disabled:opacity-60">
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-ui">{m.name}</span>
                              <span className="block truncate text-xs text-fg-muted">{[m.clientName, m.matterNumber].filter(Boolean).join(' · ')}</span>
                            </span>
                            {already && <Badge tone="positive">{t('alreadyLinked')}</Badge>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
