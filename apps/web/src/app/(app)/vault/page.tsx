'use client';
import { useDeferredValue, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { FolderClosed, Plus, Search, Trash2 } from 'lucide-react';
import type { ProjectDTO } from '@edura/shared';
import { useTranslations } from 'next-intl';
import {
  Badge, Button, EmptyState, ErrorState, Input, PageHeader, SkeletonRows, StatusDot,
  Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, buttonVariants,
} from '@/components/ui';
import { projectsQuery } from '@/lib/route-queries';
import { usePrefetchRoute, type IntentHandlers } from '@/lib/prefetch';
import { formatBytes } from '@/lib/utils';
import { errMsg, timeAgo } from '@/components/vault/shared';
import { StarterPackAction } from '@/components/activation/StarterPacks'; // Phase 13 — A1

// The create dialog (and its form library) loads when it is opened, not with the list.
const CreateProjectDialog = dynamic(() => import('@/components/vault/CreateProjectDialog').then((m) => m.CreateProjectDialog), { ssr: false });

export default function VaultPage() {
  const tr = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const projects = useQuery(projectsQuery());
  const deferredQ = useDeferredValue(q);
  // Opening a project is the obvious next step: warm its page and detail query on hover, focus or press.
  const { intent } = usePrefetchRoute();

  const filtered = useMemo(() => {
    const needle = deferredQ.trim().toLowerCase();
    const list = projects.data ?? [];
    return needle ? list.filter((p) => (p.name + ' ' + p.description).toLowerCase().includes(needle)) : list;
  }, [projects.data, deferredQ]);

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <PageHeader
        title={tr('vault.title')}
        subtitle={tr('vault.subtitle')}
        actions={(
          <>
            <Link href="/vault/recycle" className={buttonVariants({ variant: 'ghost' })}><Trash2 className="h-4 w-4" />{tr('vaultP7.recycleBin')}</Link>
            <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('vault.newProject')}</Button>
          </>
        )}
      />
      <div className="flex-1 px-4 py-6 sm:px-8">
        {/* Shown while loading too, so the table does not move down when the rows arrive. */}
        {(projects.isLoading || (projects.data?.length ?? 0) > 0) && (
          <div className="mb-4 flex items-center gap-3">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('vault.searchProjects')} className="pl-8" aria-label={tr('vault.searchProjects')} />
            </div>
            <span className="ml-auto hidden text-xs tabular-nums text-fg-subtle sm:inline">
              {projects.data && tr('vaultP9.projectCount', { count: filtered.length })}
            </span>
          </div>
        )}

        {projects.isLoading ? (
          <TableContainer><SkeletonRows rows={6} header rowClassName="h-[63px]" /></TableContainer>
        ) : projects.isError ? (
          <ErrorState description={errMsg(projects.error)} onRetry={() => projects.refetch()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<FolderClosed />}
            title={q ? tr('vault.noMatches') : tr('vault.noProjects')}
            description={q ? tr('vault.noMatchesDescription') : tr('vault.noProjectsDescription')}
            action={!q && <StarterPackAction area="vault"><Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('vault.newProject')}</Button></StarterPackAction>}
          />
        ) : (
          <TableContainer>
            <Table className="table-fixed">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-4">{tr('vaultP9.cols.name')}</TableHead>
                  <TableHead className="hidden w-40 md:table-cell">{tr('vaultP9.cols.status')}</TableHead>
                  <TableHead numeric className="hidden w-24 sm:table-cell">{tr('vaultP9.cols.files')}</TableHead>
                  <TableHead numeric className="hidden w-28 lg:table-cell">{tr('vaultP9.cols.size')}</TableHead>
                  <TableHead className="w-32 pr-4 text-right sm:w-36">{tr('vaultP9.cols.updated')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((p) => <ProjectRow key={p.id} p={p} onOpen={() => router.push('/vault/' + p.id)} intent={intent('/vault/' + p.id)} />)}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </div>
      {open && <CreateProjectDialog open onOpenChange={setOpen} onCreated={(p) => router.push('/vault/' + p.id)} />}
    </div>
  );
}

function ProjectRow({ p, onOpen, intent }: { p: ProjectDTO; onOpen: () => void; intent: IntentHandlers }) {
  const tr = useTranslations();
  const processing = p.fileCount - p.readyCount;
  return (
    <TableRow interactive onClick={onOpen} {...intent}>
      <TableCell className="h-auto py-3 pl-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-fg-muted">
            <FolderClosed className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <Link
                href={'/vault/' + p.id}
                onClick={(e) => e.stopPropagation()}
                className="truncate text-sm font-medium text-fg hover:underline hover:underline-offset-2"
                title={p.name}
              >
                {p.name}
              </Link>
              {p.isKnowledgeBase && <Badge tone="accent" className="shrink-0">{tr('vault.knowledgeBase')}</Badge>}
              {p.permission !== 'owner' && p.permission !== 'admin' && <Badge variant="outline" className="shrink-0">{tr('vaultL2.project.sharedAs', { permission: ['view', 'edit'].includes(p.permission) ? tr(`vaultL2.project.permission.${p.permission}`) : p.permission })}</Badge>}
            </div>
            <p className="mt-0.5 truncate text-xs text-fg-subtle" title={p.description || undefined}>{p.description || tr('vaultL2.project.noDescription')}</p>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden md:table-cell">
        {p.fileCount === 0
          ? <StatusDot tone="neutral" label={tr('vaultP9.status.empty')} className="text-xs" />
          : processing > 0
            ? <StatusDot tone="accent" pulse label={tr('vaultP9.status.processing', { count: processing })} className="text-xs" />
            : <StatusDot tone="positive" label={tr('vaultP9.status.ready')} className="text-xs" />}
      </TableCell>
      <TableCell numeric className="hidden text-fg-muted sm:table-cell">{p.fileCount}</TableCell>
      <TableCell numeric className="hidden text-fg-muted lg:table-cell">{formatBytes(p.sizeBytes)}</TableCell>
      <TableCell className="truncate pr-4 text-right text-xs text-fg-subtle">{timeAgo(p.updatedAt)}</TableCell>
    </TableRow>
  );
}
