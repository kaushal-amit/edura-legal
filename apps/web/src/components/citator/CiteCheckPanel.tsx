'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileText, Scale } from 'lucide-react';
import type { CitatorConfigDTO, CiteCheckSummaryDTO, FileDTO, ProjectDTO } from '@edura/shared';
import { Card, EmptyState, Field, Notice, Select, Skeleton, StatusDot, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { CiteCheckButton } from './CiteCheckButton';
import { FLAG_META } from './shared';

const when = (iso: string) => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

/** Start a cite check on pasted text or a Vault file, and list recent checks. */
export function CiteCheckPanel() {
  const t = useTranslations('citator.panel');
  const tf = useTranslations('citator.shared');
  const [mode, setMode] = useState<'text' | 'file'>('text');
  const [text, setText] = useState('');
  const [projectId, setProjectId] = useState('');
  const [fileId, setFileId] = useState('');
  const config = useQuery({ queryKey: ['citator-config'], queryFn: () => api.get<CitatorConfigDTO>('/citator/config'), staleTime: 60_000 });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects') });
  const files = useQuery({ queryKey: ['project-files', projectId], queryFn: () => api.get<FileDTO[]>(`/projects/${projectId}/files`), enabled: !!projectId });
  const checks = useQuery({
    queryKey: ['cite-checks'], queryFn: () => api.get<CiteCheckSummaryDTO[]>('/citator/checks'),
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === 'queued' || c.status === 'running') ? 4000 : false),
  });
  const ready = (files.data ?? []).filter((f) => f.status === 'ready');

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card className="space-y-5 p-5 sm:p-6">
        <div>
          <h2 className="font-display text-xl leading-tight">{t('title')}</h2>
          <p className="mt-1 text-ui text-fg-muted">{t('intro')}</p>
        </div>
        {config.data && !config.data.courtListenerConfigured && (
          <Notice tone="warning">{config.data.tokenNote}</Notice>
        )}
        <Tabs value={mode} onValueChange={(v) => setMode(v as 'text' | 'file')}>
          <TabsList>
            <TabsTrigger value="text">{t('pasteText')}</TabsTrigger>
            <TabsTrigger value="file">{t('vaultFile')}</TabsTrigger>
          </TabsList>
          <TabsContent value="text" className="pt-3">
            <Field label={t('textToCheck')} htmlFor="cite-text" hint={t('charCount', { count: text.length.toLocaleString() })}>
              <Textarea id="cite-text" value={text} onChange={(e) => setText(e.target.value.slice(0, 200_000))} rows={10} placeholder={t('textPlaceholder')} />
            </Field>
            <div className="mt-3 flex justify-end">
              <CiteCheckButton sourceKind="text" text={text} variant="primary" size="md" disabled={!text.trim()} label={t('run')} />
            </div>
          </TabsContent>
          <TabsContent value="file" className="space-y-3 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('project')} htmlFor="cite-project">
                <Select id="cite-project" value={projectId} onChange={(e) => { setProjectId(e.target.value); setFileId(''); }}>
                  <option value="">{t('chooseProject')}</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Field label={t('file')} htmlFor="cite-file">
                <Select id="cite-file" value={fileId} onChange={(e) => setFileId(e.target.value)} disabled={!projectId || files.isLoading}>
                  <option value="">{projectId && !files.isLoading && !ready.length ? t('noReadyFiles') : t('chooseFile')}</option>
                  {ready.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </Select>
              </Field>
            </div>
            <div className="flex justify-end">
              <CiteCheckButton sourceKind="file" sourceId={fileId || undefined} variant="primary" size="md" disabled={!fileId} label={t('run')} />
            </div>
          </TabsContent>
        </Tabs>
      </Card>

      <section aria-labelledby="recent-checks" className="min-w-0">
        <h2 id="recent-checks" className="eyebrow mb-3">{t('recent')}</h2>
        {checks.isLoading ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : !checks.data?.length ? (
          <EmptyState compact icon={<Scale />} title={t('none')} description={t('noneDesc')} />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-card">
            {checks.data.map((c) => (
              <li key={c.id}>
                <Link href={`/research/cite-checks/${c.id}`} className="block px-4 py-3 transition-colors hover:bg-surface-2 focus:outline-none focus-visible:bg-surface-2">
                  <div className="flex items-center gap-2">
                    {c.sourceKind === 'file' && <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate text-ui font-medium">{c.title || t('untitled')}</span>
                    {c.status !== 'done' && <StatusDot tone={c.status === 'failed' ? 'negative' : 'accent'} pulse={c.status !== 'failed'} label={t('status.' + c.status)} className="text-xs" />}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
                    {(['red', 'amber', 'green', 'grey'] as const).filter((f) => c.counts[f]).map((f) => (
                      <span key={f} className="inline-flex items-center gap-1.5 tabular-nums"><span className={`h-1.5 w-1.5 rounded-full ${FLAG_META[f].dot}`} aria-hidden />{c.counts[f]}<span className="sr-only"> {tf('flag.' + f)}</span></span>
                    ))}
                    <span className="ml-auto tabular-nums text-fg-subtle">{when(c.createdAt)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
