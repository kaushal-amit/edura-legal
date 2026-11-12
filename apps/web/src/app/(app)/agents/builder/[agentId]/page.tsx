'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ArrowLeft, Copy, Download, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { CustomAgentDTO } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, PageHeader, PageSkeleton, Skeleton, StatusDot, Tabs, TabsList, TabsTrigger, buttonVariants, type ActionItem } from '@/components/ui';
import { errMsg } from '@/components/vault/shared';
import { AgentEditor, type AgentSavePayload } from '@/components/agent-builder/AgentEditor';
import { agentKeys, useAgent } from '@/components/agent-builder/hooks';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';

type Tab = 'build' | 'improve' | 'run' | 'guardrails' | 'test' | 'sharing' | 'versions' | 'runs';

// Tabs other than the definition load their code when first opened.
const panelSkeleton = () => <div className="space-y-3"><Skeleton className="h-9 w-full max-w-md" /><Skeleton className="h-40 w-full rounded-lg" /><Skeleton className="h-24 w-full rounded-lg" /></div>;
const RunPanel = dynamic(() => import('@/components/agent-builder/RunPanel').then((m) => m.RunPanel), { loading: panelSkeleton });
const RunsPanel = dynamic(() => import('@/components/agent-builder/Panels').then((m) => m.RunsPanel), { loading: panelSkeleton });
const SharingPanel = dynamic(() => import('@/components/agent-builder/Panels').then((m) => m.SharingPanel), { loading: panelSkeleton });
const VersionsPanel = dynamic(() => import('@/components/agent-builder/Panels').then((m) => m.VersionsPanel), { loading: panelSkeleton });
const AgentAssistant = dynamic(() => import('@/components/agent-builder/AgentAssistant').then((m) => m.AgentAssistant), { loading: panelSkeleton }); // Phase 8 — F
// Phase 11 — B5: guardrails and the simulation (Test) tab.
const GuardrailsPanel = dynamic(() => import('@/components/guardrails-p11/GuardrailsEditor').then((m) => m.GuardrailsPanel), { loading: panelSkeleton });
const TestPanel = dynamic(() => import('@/components/guardrails-p11/TestPanel').then((m) => m.TestPanel), { loading: panelSkeleton });

export default function AgentDetailPage() {
  const t = useTranslations('agentBuilder.detail');
  const tc = useTranslations('agentBuilder.common');
  const tg = useTranslations('guardrailsP11'); // Phase 11 — B5
  const { agentId } = useParams<{ agentId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const agent = useAgent(agentId);
  const [tab, setTab] = useState<Tab | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (agent.isLoading) return <PageSkeleton variant="detail" />;
  if (agent.isError || !agent.data) {
    return <div className="px-4 py-8 sm:px-8"><ErrorState description={errMsg(agent.error)} onRetry={() => agent.refetch()} /></div>;
  }
  const a = agent.data;
  const canView = !!a.config;
  const canAuthor = me.data ? me.data.role !== 'viewer' && me.data.role !== 'guest' : false;
  const current: Tab = tab ?? (canView ? 'build' : 'run');

  const refresh = (next?: CustomAgentDTO) => {
    if (next) qc.setQueryData(agentKeys.one(a.id), next);
    return Promise.all([qc.invalidateQueries({ queryKey: agentKeys.one(a.id) }), qc.invalidateQueries({ queryKey: ['agent-builder', 'list'] }), qc.invalidateQueries({ queryKey: agentKeys.versions(a.id) })]);
  };

  async function save(payload: AgentSavePayload) {
    setSaving(true);
    try {
      const next = await api.patch<CustomAgentDTO>(`/agent-builder/agents/${a.id}`, payload);
      await refresh(next);
      toast.success(next.version === a.version ? t('noChanges') : t('savedVersion', { version: next.version }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function action(fn: () => Promise<unknown>, ok: string) {
    try { await fn(); toast.success(ok); } catch (e) { toast.error(errorMessage(e)); }
  }

  const tabs: { id: Tab; label: string }[] = [
    ...(canView ? [{ id: 'build' as const, label: a.canEdit ? t('tabBuild') : t('tabDefinition') }] : []),
    ...(a.canEdit && canAuthor ? [{ id: 'improve' as const, label: t('tabEditAi') }] : []), // Phase 8 — F
    { id: 'run', label: a.canEdit ? t('tabTestRun') : t('tabRun') },
    ...(canView ? [{ id: 'guardrails' as const, label: tg('tabGuardrails') }] : []), // Phase 11 — B5
    ...(a.canEdit && canAuthor && a.canRun ? [{ id: 'test' as const, label: tg('tabTest') }] : []),
    ...(canView ? [{ id: 'sharing' as const, label: t('tabSharing') }, { id: 'versions' as const, label: t('tabVersions') }] : []),
    { id: 'runs', label: t('tabRuns') },
  ];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={a.name}
        subtitle={t('subtitle', { handle: a.handle, owner: a.ownerName, version: a.version })}
        bordered={false}
        meta={
          <>
            <Badge>{tc('level.' + a.myLevel)}</Badge>
            <StatusDot tone={a.visibility === 'published' ? 'positive' : 'neutral'} label={tc('visibility.' + a.visibility)} />
            {a.publishStatus !== 'draft' && <StatusDot tone={a.publishStatus === 'pending' ? 'caution' : a.publishStatus === 'rejected' ? 'negative' : 'positive'} label={tc('publish.' + a.publishStatus)} />}
            {a.archived && <Badge>{t('archivedBadge')}</Badge>}
          </>
        }
        actions={<Link href="/agents/builder" className={buttonVariants({ variant: 'secondary' })}><ArrowLeft className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">{t('allAgents')}</span></Link>}
        overflow={canView ? ([
          ...(canAuthor ? [{ id: 'dup', label: t('duplicate'), icon: <Copy />, onSelect: () => void action(async () => {
            const copy = await api.post<CustomAgentDTO>(`/agent-builder/agents/${a.id}/duplicate`);
            await qc.invalidateQueries({ queryKey: ['agent-builder', 'list'] });
            router.push(`/agents/builder/${copy.id}`);
          }, t('copyCreated')) }] : []),
          { id: 'export', label: t('exportJson'), icon: <Download />, onSelect: () => { window.location.href = `/api/agent-builder/agents/${a.id}/export`; } },
          ...(a.canManage ? [{ id: 'archive', label: a.archived ? t('unarchive') : t('archive'), icon: a.archived ? <ArchiveRestore /> : <Archive />, onSelect: () => void action(async () => {
            const next = await api.post<CustomAgentDTO>(`/agent-builder/agents/${a.id}/archive`, { archived: !a.archived });
            await refresh(next);
          }, a.archived ? t('restored') : t('archivedToast')) }] : []),
          ...(a.canManage ? [{ id: 'del', label: t('deleteEllipsis'), icon: <Trash2 />, danger: true, separatorBefore: true, onSelect: () => setConfirmDelete(true) }] : []),
        ] as ActionItem[]) : undefined}
      >
        <Tabs value={current} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList className="overflow-x-auto">
            {tabs.map((x) => <TabsTrigger key={x.id} value={x.id}>{x.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="max-w-4xl px-4 py-6 sm:px-8">
          {current === 'build' && a.config && (
            <>
              {!a.canEdit && <p className="mb-4 text-ui text-fg-muted">{t('viewOnly')}</p>}
              <AgentEditor key={`${a.id}-${a.version}`} initial={a.config} initialHandle={a.handle} readOnly={!a.canEdit} saving={saving} onSave={save} />
            </>
          )}
          {current === 'run' && (a.archived ? (
            <EmptyState title={t('isArchived')} description={t('isArchivedDesc')} />
          ) : !a.canRun ? (
            <EmptyState title={t('readOnlyAccess')} description={t('readOnlyAccessDesc')} />
          ) : (
            <RunPanel
              key={`${a.id}-${a.version}`}
              agentId={a.id}
              fields={a.inputs}
              test={a.canEdit}
              title={a.canEdit ? t('testVersion', { version: a.version }) : t('runNamed', { name: a.name })}
              description={a.canEdit
                ? t('testDesc')
                : a.description || t('runDesc')}
            />
          ))}
          {current === 'guardrails' && <GuardrailsPanel target={{ kind: 'agents', id: a.id }} />}
          {current === 'test' && <TestPanel kind="agents" targetId={a.id} currentVersion={a.version} publishedVersion={a.visibility === 'published' ? a.approvedVersion : null} />}
          {current === 'improve' && <AgentAssistant agentId={a.id} onAccepted={(next) => { void refresh(next); setTab('build'); }} />}
          {current === 'sharing' && <SharingPanel agent={a} />}
          {current === 'versions' && <VersionsPanel agent={a} />}
          {current === 'runs' && <RunsPanel agentId={a.id} />}
        </div>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent title={t('deleteTitle', { name: a.name })} description={t('deleteDesc')}>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>{t('cancel')}</Button>
            <Button variant="danger" onClick={() => void action(async () => {
              await api.del(`/agent-builder/agents/${a.id}`);
              await qc.invalidateQueries({ queryKey: ['agent-builder'] });
              router.replace('/agents/builder');
            }, t('deleted'))}>{t('deleteAgent')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
