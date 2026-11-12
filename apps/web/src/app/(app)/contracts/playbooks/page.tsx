'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpenCheck, MessagesSquare, Plus, ShieldCheck, Sparkles, Wand2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useFeature } from '@/lib/features';
import { toast } from 'sonner';
import type { PlaybookDTO, PlaybookDetailDTO, PlaybookTemplateDTO } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { errText } from '@/components/contracts/shared';

export default function PlaybooksPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const list = useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks') });
  const templates = useQuery({ queryKey: ['playbook-templates'], queryFn: () => api.get<PlaybookTemplateDTO[]>('/playbooks/templates'), enabled: canCreate });
  const [genOpen, setGenOpen] = useState(false);
  const tp = useTranslations('playbookP7');
  const tr = useTranslations();
  const tl = useTranslations('playbooksL2');
  const builderOn = useFeature('playbook_builder');
  const isAdmin = me.data?.role === 'owner' || me.data?.role === 'admin';

  const create = useMutation({
    mutationFn: () => api.post<PlaybookDetailDTO>('/playbooks', { name: tl('untitled'), rules: [] }),
    onSuccess: (p) => { void qc.invalidateQueries({ queryKey: ['playbooks'] }); router.push(`/contracts/playbooks/${p.id}`); },
    onError: (e) => toast.error(errText(e)),
  });
  const seed = useMutation({
    mutationFn: (name: string) => api.post<PlaybookDTO[]>('/playbooks/seed', { templates: [name] }),
    onSuccess: (rows) => {
      void qc.invalidateQueries({ queryKey: ['playbooks'] }); void qc.invalidateQueries({ queryKey: ['playbook-templates'] });
      toast.success(rows.length ? tl('created', { name: rows[0]!.name }) : tl('alreadyExists'));
    },
    onError: (e) => toast.error(errText(e)),
  });
  const missing = (templates.data ?? []).filter((t) => !t.exists);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: tr('contracts.title'), href: '/contracts' }, { label: tr('contracts.playbooks') }]}
        title={tl('title')}
        subtitle={tl('subtitle')}
        actions={canCreate ? (
          <>
            <Button variant="secondary" aria-label={tl('generateFromContract')} onClick={() => setGenOpen(true)}><Wand2 className="h-4 w-4" /><span className="hidden sm:inline">{tl('generateFromContract')}</span></Button>
            <Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" />{tl('newPlaybook')}</Button>
          </>
        ) : undefined}
        overflow={canCreate ? [
          { id: 'builder', label: tp('builder.link'), icon: <MessagesSquare />, href: '/contracts/playbooks/builder', hidden: !builderOn },
          { id: 'admin', label: tp('admin.link'), icon: <ShieldCheck />, href: '/contracts/playbooks/admin', hidden: !isAdmin },
        ] : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {list.isLoading ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-36 rounded-lg" />)}</div>
        ) : list.isError ? (
          <ErrorState description={errText(list.error)} onRetry={() => void list.refetch()} />
        ) : !list.data?.length ? (
          <EmptyState icon={<BookOpenCheck />} title={tl('empty')} description={tl('emptyDesc')} />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {list.data.map((p) => (
              <Link key={p.id} href={`/contracts/playbooks/${p.id}`} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                <Card interactive className="flex h-full flex-col p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="eyebrow truncate">{p.contractType}</div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {p.template && <Badge variant="outline"><Sparkles />{tl('template')}</Badge>}
                      {!p.published && <Badge>{tl('draft')}</Badge>}
                    </div>
                  </div>
                  <div className="mt-1 font-display text-xl text-fg">{p.name}</div>
                  <p className="mt-1.5 line-clamp-2 text-ui leading-relaxed text-fg-muted">{p.description || tl('noDescription')}</p>
                  <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-4 text-xs text-fg-subtle">
                    <span className="tabular-nums">{tl('ruleCount', { count: p.ruleCount })}</span>
                    {p.partySide && <><span aria-hidden>·</span><span>{tl('actingFor', { side: p.partySide })}</span></>}
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        )}

        {canCreate && missing.length > 0 && (
          <section className="mt-10">
            <h2 className="eyebrow mb-3">{tl('createFromTemplate')}</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {missing.map((t) => (
                <Card key={t.name} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-fg">{t.name}</div>
                    <p className="mt-0.5 line-clamp-2 text-ui text-fg-muted">{t.description}</p>
                  </div>
                  <Button variant="secondary" size="sm" className="shrink-0 self-start sm:self-auto" loading={seed.isPending && seed.variables === t.name} onClick={() => seed.mutate(t.name)}>{tl('createWithRules', { count: t.ruleCount })}</Button>
                </Card>
              ))}
            </div>
          </section>
        )}
      </div>
      <GenerateDialog open={genOpen} onOpenChange={setGenOpen} onDone={(p) => { void qc.invalidateQueries({ queryKey: ['playbooks'] }); router.push(`/contracts/playbooks/${p.id}`); }} />
    </div>
  );
}

function GenerateDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; onDone: (p: PlaybookDetailDTO) => void }) {
  const tl = useTranslations('playbooksL2');
  const tcm = useTranslations('common');
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [side, setSide] = useState('');
  const m = useMutation({
    mutationFn: () => api.upload<PlaybookDetailDTO>('/playbooks/generate', [file!], { ...(name ? { name } : {}), ...(side ? { partySide: side } : {}) }),
    onSuccess: (p) => { toast.success(tl('drafted', { count: p.rules.length })); onOpenChange(false); setFile(null); onDone(p); },
    onError: (e) => toast.error(errText(e, tl('generateFailed'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tl('generateTitle')} description={tl('generateDesc')}>
        <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (file) m.mutate(); }}>
          <div>
            <Button type="button" variant="secondary" onClick={() => ref.current?.click()}>{file ? tl('changeFile') : tl('chooseContract')}</Button>
            {file && <span className="ml-3 text-ui text-fg-muted">{file.name}</span>}
            <input ref={ref} type="file" className="hidden" accept=".pdf,.docx,.doc,.txt,.md,.rtf,.html" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ''; }} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={tl('nameOptional')} htmlFor="gname"><Input id="gname" value={name} onChange={(e) => setName(e.target.value)} placeholder={tl('namePlaceholder')} /></Field>
            <Field label={tl('actForOptional')} htmlFor="gside"><Input id="gside" value={side} onChange={(e) => setSide(e.target.value)} placeholder={tl('actForPlaceholder')} /></Field>
          </div>
          {m.isPending && <p className="text-ui text-fg-muted">{tl('drafting')}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tcm('cancel')}</Button>
            <Button type="submit" disabled={!file} loading={m.isPending}>{tl('generate')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
