'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileText, Info, Scale } from 'lucide-react';
import type { CitatorConfigDTO, CiteCheckSummaryDTO, FileDTO, ProjectDTO } from '@edura/shared';
import { Badge, Card, EmptyState, Field, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { CiteCheckButton } from './CiteCheckButton';
import { FLAG_META } from './shared';

const when = (iso: string) => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

/** Start a cite check on pasted text or a Vault file, and list recent checks. */
export function CiteCheckPanel() {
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
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card className="space-y-4 p-4 sm:p-5">
        <div>
          <h2 className="font-display text-lg">Cite check</h2>
          <p className="text-sm text-fg-muted">Find the case citations in a brief or memo, resolve them on CourtListener, and see how later opinions treat each case.</p>
        </div>
        {config.data && !config.data.courtListenerConfigured && (
          <div role="note" className="flex gap-2 rounded-md border border-caution/40 bg-caution-soft px-3 py-2 text-sm">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden />
            <span>{config.data.tokenNote}</span>
          </div>
        )}
        <Tabs value={mode} onValueChange={(v) => setMode(v as 'text' | 'file')}>
          <TabsList>
            <TabsTrigger value="text">Paste text</TabsTrigger>
            <TabsTrigger value="file">Vault file</TabsTrigger>
          </TabsList>
          <TabsContent value="text" className="pt-3">
            <Field label="Text to check" htmlFor="cite-text" hint={`${text.length.toLocaleString()} / 200,000 characters`}>
              <Textarea id="cite-text" value={text} onChange={(e) => setText(e.target.value.slice(0, 200_000))} rows={10} placeholder="Paste a brief, memo or draft. E.g. Bell Atlantic Corp. v. Twombly, 550 U.S. 544 (2007)." />
            </Field>
            <div className="mt-3 flex justify-end">
              <CiteCheckButton sourceKind="text" text={text} variant="primary" size="md" disabled={!text.trim()} label="Run cite check" />
            </div>
          </TabsContent>
          <TabsContent value="file" className="space-y-3 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Project" htmlFor="cite-project">
                <Select id="cite-project" value={projectId} onChange={(e) => { setProjectId(e.target.value); setFileId(''); }}>
                  <option value="">Choose a project</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Field label="File" htmlFor="cite-file">
                <Select id="cite-file" value={fileId} onChange={(e) => setFileId(e.target.value)} disabled={!projectId || files.isLoading}>
                  <option value="">{projectId && !files.isLoading && !ready.length ? 'No ready files' : 'Choose a file'}</option>
                  {ready.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </Select>
              </Field>
            </div>
            <div className="flex justify-end">
              <CiteCheckButton sourceKind="file" sourceId={fileId || undefined} variant="primary" size="md" disabled={!fileId} label="Run cite check" />
            </div>
          </TabsContent>
        </Tabs>
      </Card>

      <section aria-labelledby="recent-checks" className="space-y-2">
        <h2 id="recent-checks" className="text-sm font-medium text-fg-muted">Recent cite checks</h2>
        {checks.isLoading ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : !checks.data?.length ? (
          <EmptyState icon={<Scale className="h-7 w-7" />} title="No cite checks yet" description="Run one on a brief, a Vault file, an Assist answer or a research report." />
        ) : (
          <ul className="space-y-2">
            {checks.data.map((c) => (
              <li key={c.id}>
                <Link href={`/research/cite-checks/${c.id}`} className="block rounded-lg border border-border bg-surface p-3 hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <div className="flex items-center gap-2">
                    {c.sourceKind === 'file' && <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.title || 'Untitled'}</span>
                    {c.status !== 'done' && <Badge tone={c.status === 'failed' ? 'negative' : 'accent'}>{c.status}</Badge>}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
                    {(['red', 'amber', 'green', 'grey'] as const).filter((f) => c.counts[f]).map((f) => (
                      <span key={f} className="inline-flex items-center gap-1"><span className={`h-2 w-2 rounded-full ${FLAG_META[f].dot}`} aria-hidden />{c.counts[f]}<span className="sr-only"> {FLAG_META[f].label}</span></span>
                    ))}
                    <span className="ml-auto">{when(c.createdAt)}</span>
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
