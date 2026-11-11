'use client';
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
import { LEVEL_LABEL, PUBLISH_LABEL, VISIBILITY_LABEL, agentKeys, useAgent } from '@/components/agent-builder/hooks';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';

type Tab = 'build' | 'run' | 'sharing' | 'versions' | 'runs';

export default function AgentDetailPage() {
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
      toast.success(next.version === a.version ? 'No changes to save' : `Saved as version ${next.version}`);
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
    ...(canView ? [{ id: 'build' as const, label: a.canEdit ? 'Build' : 'Definition' }] : []),
    { id: 'run', label: a.canEdit ? 'Test run' : 'Run' },
    ...(canView ? [{ id: 'sharing' as const, label: 'Sharing' }, { id: 'versions' as const, label: 'Versions' }] : []),
    { id: 'runs', label: 'Runs' },
  ];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={a.name}
        subtitle={`@${a.handle} · ${a.ownerName} · version ${a.version}`}
        actions={(
          <div className="flex items-center gap-2">
            <Link href="/agents/builder" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-border px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg"><ArrowLeft className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">All agents</span></Link>
            {canView && (
              <Menu>
                <MenuTrigger asChild><Button variant="secondary" size="icon" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></Button></MenuTrigger>
                <MenuContent align="end" className="w-52">
                  {canAuthor && (
                    <MenuItem onSelect={() => void action(async () => {
                      const copy = await api.post<CustomAgentDTO>(`/agent-builder/agents/${a.id}/duplicate`);
                      await qc.invalidateQueries({ queryKey: ['agent-builder', 'list'] });
                      router.push(`/agents/builder/${copy.id}`);
                    }, 'Copy created')}><Copy className="h-4 w-4" />Duplicate</MenuItem>
                  )}
                  <MenuItem onSelect={() => { window.location.href = `/api/agent-builder/agents/${a.id}/export`; }}><Download className="h-4 w-4" />Export JSON</MenuItem>
                  {a.canManage && (
                    <MenuItem onSelect={() => void action(async () => {
                      const next = await api.post<CustomAgentDTO>(`/agent-builder/agents/${a.id}/archive`, { archived: !a.archived });
                      await refresh(next);
                    }, a.archived ? 'Agent restored' : 'Agent archived')}>
                      {a.archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}{a.archived ? 'Unarchive' : 'Archive'}
                    </MenuItem>
                  )}
                  {a.canManage && <MenuItem danger onSelect={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" />Delete…</MenuItem>}
                </MenuContent>
              </Menu>
            )}
          </div>
        )}
      />
      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2 sm:px-8">
        <Badge>{LEVEL_LABEL[a.myLevel]}</Badge>
        <Badge tone={a.visibility === 'published' ? 'positive' : 'neutral'}>{VISIBILITY_LABEL[a.visibility]}</Badge>
        {a.publishStatus !== 'draft' && <Badge tone={a.publishStatus === 'pending' ? 'caution' : a.publishStatus === 'rejected' ? 'negative' : 'positive'}>{PUBLISH_LABEL[a.publishStatus]}</Badge>}
        {a.archived && <Badge>Archived</Badge>}
      </div>
      <TabBar className="px-4 sm:px-8" tabs={tabs} value={current} onChange={setTab} />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
          {current === 'build' && a.config && (
            <>
              {!a.canEdit && <p className="mb-4 text-sm text-fg-muted">You can view this agent but not change it. Duplicate it to make your own version.</p>}
              <AgentEditor key={`${a.id}-${a.version}`} initial={a.config} initialHandle={a.handle} readOnly={!a.canEdit} saving={saving} onSave={save} />
            </>
          )}
          {current === 'run' && (a.archived ? (
            <Card><EmptyState title="This agent is archived" description="Unarchive it to run it again." /></Card>
          ) : !a.canRun ? (
            <Card><EmptyState title="Read-only access" description="Your role cannot start agent runs." /></Card>
          ) : (
            <RunPanel
              key={`${a.id}-${a.version}`}
              agentId={a.id}
              fields={a.inputs}
              test={a.canEdit}
              title={a.canEdit ? `Test version ${a.version}` : `Run ${a.name}`}
              description={a.canEdit
                ? 'Runs the latest saved version, even before it is published. Add documents to the agent\'s knowledge, or mention it in Assist to use a thread\'s files.'
                : a.description || 'Fill in the inputs and describe the task.'}
            />
          ))}
          {current === 'sharing' && <SharingPanel agent={a} />}
          {current === 'versions' && <VersionsPanel agent={a} />}
          {current === 'runs' && <RunsPanel agentId={a.id} />}
        </div>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent title={`Delete ${a.name}?`} description="This removes the agent and its version history for everyone. Runs already made keep their output. This cannot be undone; archiving hides it instead.">
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void action(async () => {
              await api.del(`/agent-builder/agents/${a.id}`);
              await qc.invalidateQueries({ queryKey: ['agent-builder'] });
              router.replace('/agents/builder');
            }, 'Agent deleted')}>Delete agent</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
