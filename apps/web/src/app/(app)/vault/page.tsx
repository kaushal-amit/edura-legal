'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { FolderClosed, Plus, Search, Trash2 } from 'lucide-react';
import type { ProjectDTO } from '@edura/shared';
import { useTranslations } from 'next-intl';
import { Badge, Button, Card, EmptyState, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { CreateProjectDialog } from '@/components/vault/CreateProjectDialog';
import { ErrorNote, Skeleton, timeAgo } from '@/components/vault/shared';

export default function VaultPage() {
  const tr = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects') });

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = projects.data ?? [];
    return needle ? list.filter((p) => (p.name + ' ' + p.description).toLowerCase().includes(needle)) : list;
  }, [projects.data, q]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={tr('vault.title')}
        subtitle={tr('vault.subtitle')}
        actions={(
          <div className="flex items-center gap-2">
            <Link href="/vault/recycle"><Button variant="ghost"><Trash2 className="h-4 w-4" />{tr('vaultP7.recycleBin')}</Button></Link>
            <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('vault.newProject')}</Button>
          </div>
        )}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
        {(projects.data?.length ?? 0) > 0 && (
          <div className="relative mb-5 max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('vault.searchProjects')} className="pl-8" aria-label={tr('vault.searchProjects')} />
          </div>
        )}

        {projects.isLoading ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-36 rounded-lg" />)}
          </div>
        ) : projects.isError ? (
          <ErrorNote error={projects.error} onRetry={() => projects.refetch()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<FolderClosed className="h-8 w-8" />}
            title={q ? tr('vault.noMatches') : tr('vault.noProjects')}
            description={q ? tr('vault.noMatchesDescription') : tr('vault.noProjectsDescription')}
            action={!q && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('vault.newProject')}</Button>}
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {filtered.map((p) => <ProjectCard key={p.id} p={p} />)}
          </div>
        )}
      </div>
      <CreateProjectDialog open={open} onOpenChange={setOpen} onCreated={(p) => router.push('/vault/' + p.id)} />
    </div>
  );
}

function ProjectCard({ p }: { p: ProjectDTO }) {
  const tr = useTranslations();
  const processing = p.fileCount - p.readyCount;
  const pct = p.fileCount ? Math.round((p.readyCount / p.fileCount) * 100) : 0;
  return (
    <Link href={'/vault/' + p.id} className="group rounded-lg focus-visible:outline-2">
      <Card className="flex h-full flex-col p-4 transition-colors group-hover:border-border-strong">
        <div className="flex items-start justify-between gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
            <FolderClosed className="h-4 w-4" />
          </div>
          <div className="flex gap-1.5">
            {p.isKnowledgeBase && <Badge tone="accent">{tr('vault.knowledgeBase')}</Badge>}
            {p.permission !== 'owner' && p.permission !== 'admin' && <Badge>Shared · {p.permission}</Badge>}
          </div>
        </div>
        <div className="mt-3 line-clamp-1 font-display text-[17px]">{p.name}</div>
        <p className="mt-1 line-clamp-2 min-h-[2.5em] text-[13px] text-fg-muted">{p.description || 'No description'}</p>
        <div className="mt-3">
          {p.fileCount > 0 && processing > 0 && (
            <div className="mb-2 h-1 overflow-hidden rounded-full bg-surface-3" aria-label={`${pct}% processed`}>
              <div className="h-full bg-accent transition-all" style={{ width: pct + '%' }} />
            </div>
          )}
          <div className="flex items-center justify-between text-xs text-fg-subtle">
            <span>
              {p.fileCount} {p.fileCount === 1 ? 'file' : 'files'} · {formatBytes(p.sizeBytes)}
              {processing > 0 && <span className="text-accent"> · {processing} processing</span>}
            </span>
            <span>{timeAgo(p.updatedAt)}</span>
          </div>
        </div>
      </Card>
    </Link>
  );
}
