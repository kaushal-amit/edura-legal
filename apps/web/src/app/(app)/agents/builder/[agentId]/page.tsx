'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ArrowLeft, Copy, Download, MoreHorizontal, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { CustomAgentDTO } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Menu, MenuContent, MenuItem, MenuTrigger, PageHeader, Skeleton } from '@/components/ui';
import { ErrorNote, TabBar } from '@/components/vault/shared';
import { AgentEditor, type AgentSavePayload } from '@/components/agent-builder/AgentEditor';
import { RunPanel } from '@/components/agent-builder/RunPanel';
import { RunsPanel, SharingPanel, VersionsPanel } from '@/components/agent-builder/Panels';
import { AgentAssistant } from '@/components/agent-builder/AgentAssistant'; // Phase 8 — F
import { agentKeys, useAgent } from '@/components/agent-builder/hooks';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';

type Tab = 'build' | 'improve' | 'run' | 'sharing' | 'versions' | 'runs';

export default function AgentDetailPage() {
  const t = useTranslations('agentBuilder.detail');
  const tc = useTranslations('agentBuilder.common');
  const { agentId } = useParams<{ agentId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const agent = useAgent(agentId);
  const [tab, setTab] = useState<Tab | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (agent.isLoading) return <div className="space-y-3 p-8"><Skeleton className="h-10 w-1/3" /><Skeleton className="h-64 w-full" /></div>;
  if (agent.isError || !agent.data) {
    return <div className="p-8"><ErrorNote error={agent.error} onRetry={() => agent.refetch()} /></div>;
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
    ...(canView ? [{ id: 'sharing' as const, label: t('tabSharing') }, { id: 'versions' as const, label: t('tabVersions') }] : []),
    { id: 'runs', label: t('tabRuns') },
  ];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={a.name}
        subtitle={t('subtitle', { handle: a.handle, owner: a.ownerName, version: a.version })}
        actions={(
          <div className="flex items-center gap-2">
            <Link href="/agents/builder" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-border px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg"><ArrowLeft className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">{t('allAgents')}</span></Link>
            {canView && (
              <Menu>
                <MenuTrigger asChild><Button variant="secondary" size="icon" aria-label={t('moreActions')}><MoreHorizontal className="h-4 w-4" /></Button></MenuTrigger>
                <MenuContent align="end" className="w-52">
                  {canAuthor && (
                    <MenuItem onSelect={() => void action(async () => {
                      const copy = await api.post<CustomAgentDTO>(`/agent-builder/agents/${a.id}/duplicate`);
                      await qc.invalidateQueries({ queryKey: ['agent-builder', 'list'] });
                      router.push(`/agents/builder/${copy.id}`);
                    }, t('copyCreated'))}><Copy className="h-4 w-4" />{t('duplicate')}</MenuItem>
                  )}
                  <MenuItem onSelect={() => { window.location.href = `/api/agent-builder/agents/${a.id}/export`; }}><Download className="h-4 w-4" />{t('exportJson')}</MenuItem>
                  {a.canManage && (
                    <MenuItem onSelect={() => void action(async () => {
                      const next = await api.post<CustomAgentDTO>(`/agent-builder/agents/${a.id}/archive`, { archived: !a.archived });
                      await refresh(next);
                    }, a.archived ? t('restored') : t('archivedToast'))}>
                      {a.archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}{a.archived ? t('unarchive') : t('archive')}
                    </MenuItem>
                  )}
                  {a.canManage && <MenuItem danger onSelect={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" />{t('deleteEllipsis')}</MenuItem>}
                </MenuContent>
              </Menu>
            )}
          </div>
        )}
      />
      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2 sm:px-8">
        <Badge>{tc('level.' + a.myLevel)}</Badge>
        <Badge tone={a.visibility === 'published' ? 'positive' : 'neutral'}>{tc('visibility.' + a.visibility)}</Badge>
        {a.publishStatus !== 'draft' && <Badge tone={a.publishStatus === 'pending' ? 'caution' : a.publishStatus === 'rejected' ? 'negative' : 'positive'}>{tc('publish.' + a.publishStatus)}</Badge>}
        {a.archived && <Badge>{t('archivedBadge')}</Badge>}
      </div>
      <TabBar className="px-4 sm:px-8" tabs={tabs} value={current} onChange={setTab} />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
          {current === 'build' && a.config && (
            <>
              {!a.canEdit && <p className="mb-4 text-sm text-fg-muted">{t('viewOnly')}</p>}
              <AgentEditor key={`${a.id}-${a.version}`} initial={a.config} initialHandle={a.handle} readOnly={!a.canEdit} saving={saving} onSave={save} />
            </>
          )}
          {current === 'run' && (a.archived ? (
            <Card><EmptyState title={t('isArchived')} description={t('isArchivedDesc')} /></Card>
          ) : !a.canRun ? (
            <Card><EmptyState title={t('readOnlyAccess')} description={t('readOnlyAccessDesc')} /></Card>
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
          {current === 'improve' && <AgentAssistant agentId={a.id} onAccepted={(next) => { void refresh(next); setTab('build'); }} />}
          {current === 'sharing' && <SharingPanel agent={a} />}
          {current === 'versions' && <VersionsPanel agent={a} />}
          {current === 'runs' && <RunsPanel agentId={a.id} />}
        </div>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent title={t('deleteTitle', { name: a.name })} description={t('deleteDesc')}>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>{t('cancel')}</Button>
            <Button variant="danger" onClick={() => void action(async () => {
              await api.del(`/agent-builder/agents/${a.id}`);
              await qc.invalidateQueries({ queryKey: ['agent-builder'] });
              router.replace('/agents/builder');
            }, t('deleted'))}>{t('deleteAgent')}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
