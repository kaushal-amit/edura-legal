'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Globe2, History, RotateCcw, Send, Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { CUSTOM_AGENT_SHARE_LEVELS, type CustomAgentDTO, type CustomAgentShareLevel } from '@edura/shared';
import { Badge, Button, Card, Field, Input, Select, Skeleton } from '@/components/ui';
import { RunStatusBadge } from '@/components/agents/status';
import { timeAgo } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { LEVEL_HINT, LEVEL_LABEL, PUBLISH_LABEL, agentKeys, useAgentRuns, useAgentShares, useAgentVersions } from './hooks';

function useRefresh(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: agentKeys.one(id) }),
    qc.invalidateQueries({ queryKey: ['agent-builder', 'list'] }),
    qc.invalidateQueries({ queryKey: agentKeys.shares(id) }),
    qc.invalidateQueries({ queryKey: agentKeys.versions(id) }),
  ]);
}

/** Sharing (run / view / edit / full) and publishing to the workspace (admin approval). */
export function SharingPanel({ agent }: { agent: CustomAgentDTO }) {
  const me = useMe();
  const refresh = useRefresh(agent.id);
  const shares = useAgentShares(agent.id, agent.canManage);
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<CustomAgentShareLevel>('run');
  const [busy, setBusy] = useState<string | null>(null);
  const admin = isAdminRole(me.data?.role);

  async function act(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key);
    try { await fn(); await refresh(); toast.success(ok); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  const publishedCurrent = agent.visibility === 'published' && agent.approvedVersion === agent.version;
  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-5">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base"><UserPlus className="h-4 w-4" aria-hidden />People with access</h2>
          <p className="text-sm text-fg-muted">Share with members of this workspace. Guests cannot use custom agents.</p>
        </div>
        {agent.canManage ? (
          <form
            className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              if (!email.trim()) return;
              void act('share', () => api.post(`/agent-builder/agents/${agent.id}/shares`, { email: email.trim(), level }), 'Shared').then(() => setEmail(''));
            }}
          >
            <Field label="Email" htmlFor="ab-share-email"><Input id="ab-share-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="colleague@firm.com" /></Field>
            <Field label="Access" htmlFor="ab-share-level">
              <Select id="ab-share-level" value={level} onChange={(e) => setLevel(e.target.value as CustomAgentShareLevel)}>
                {CUSTOM_AGENT_SHARE_LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
              </Select>
            </Field>
            <Button type="submit" loading={busy === 'share'}>Share</Button>
            <p className="text-xs text-fg-subtle sm:col-span-3">{LEVEL_HINT[level]}.</p>
          </form>
        ) : <p className="text-sm text-fg-muted">Only people with full access can change sharing.</p>}
        {agent.canManage && (shares.isLoading ? <Skeleton className="h-10 w-full" /> : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            <li className="flex items-center justify-between gap-3 px-3 py-2 text-sm"><span>{agent.ownerName}</span><Badge>Owner</Badge></li>
            {(shares.data ?? []).map((s) => (
              <li key={s.userId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="min-w-0"><span className="block truncate">{s.name}</span><span className="block truncate text-xs text-fg-subtle">{s.email}</span></span>
                <span className="flex items-center gap-1">
                  <Select aria-label={`Access for ${s.name}`} value={s.level} className="h-8 w-36"
                    onChange={(e) => void act(`lvl-${s.userId}`, () => api.post(`/agent-builder/agents/${agent.id}/shares`, { email: s.email, level: e.target.value }), 'Access updated')}>
                    {CUSTOM_AGENT_SHARE_LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
                  </Select>
                  <Button size="icon" variant="ghost" aria-label={`Remove ${s.name}`} loading={busy === `rm-${s.userId}`}
                    onClick={() => void act(`rm-${s.userId}`, () => api.del(`/agent-builder/agents/${agent.id}/shares/${s.userId}`), 'Access removed')}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ))}
      </Card>

      <Card className="space-y-3 p-5">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base"><Globe2 className="h-4 w-4" aria-hidden />Publish to the workspace</h2>
          <p className="text-sm text-fg-muted">Published agents can be run by every member. {admin ? 'As an admin, your publish is approved at once.' : 'An admin approves each published version.'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={agent.publishStatus === 'approved' ? 'positive' : agent.publishStatus === 'pending' ? 'caution' : agent.publishStatus === 'rejected' ? 'negative' : 'neutral'}>{PUBLISH_LABEL[agent.publishStatus]}</Badge>
          {agent.visibility === 'published' && agent.approvedVersion && <span className="text-fg-muted">Members run version {agent.approvedVersion}{agent.approvedVersion !== agent.version ? ` (latest is ${agent.version})` : ''}.</span>}
        </div>
        {agent.canManage && (
          <div className="flex flex-wrap gap-2">
            {!publishedCurrent && agent.publishStatus !== 'pending' && !agent.archived && (
              <Button loading={busy === 'publish'} onClick={() => void act('publish', () => api.post(`/agent-builder/agents/${agent.id}/publish`), admin ? 'Published' : 'Sent for approval')}>
                <Send className="h-4 w-4" aria-hidden />{agent.visibility === 'published' ? `Publish version ${agent.version}` : admin ? 'Publish' : 'Request publishing'}
              </Button>
            )}
            {(agent.visibility === 'published' || agent.publishStatus === 'pending') && (
              <Button variant="secondary" loading={busy === 'unpublish'} onClick={() => void act('unpublish', () => api.post(`/agent-builder/agents/${agent.id}/unpublish`), agent.publishStatus === 'pending' && agent.visibility !== 'published' ? 'Request withdrawn' : 'Unpublished')}>
                {agent.publishStatus === 'pending' && agent.visibility !== 'published' ? 'Withdraw request' : 'Unpublish'}
              </Button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

export function VersionsPanel({ agent }: { agent: CustomAgentDTO }) {
  const versions = useAgentVersions(agent.id);
  const refresh = useRefresh(agent.id);
  const [busy, setBusy] = useState<number | null>(null);
  return (
    <Card className="p-5">
      <h2 className="mb-3 flex items-center gap-2 font-display text-base"><History className="h-4 w-4" aria-hidden />Versions</h2>
      <p className="mb-3 text-sm text-fg-muted">Every save is a new version. Runs record the version they used.</p>
      {versions.isLoading ? <Skeleton className="h-20 w-full" /> : (
        <ol className="divide-y divide-border rounded-lg border border-border">
          {(versions.data ?? []).map((v) => (
            <li key={v.version} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium">Version {v.version}</span>
                {v.current && <Badge tone="accent" className="ml-2">Current</Badge>}
                {agent.approvedVersion === v.version && <Badge tone="positive" className="ml-2">Published</Badge>}
                <span className="block text-xs text-fg-subtle">{timeAgo(v.savedAt)}{v.savedByName ? ` · ${v.savedByName}` : ''}{v.note ? ` · ${v.note}` : ''}</span>
              </span>
              {!v.current && agent.canEdit && (
                <Button size="sm" variant="ghost" loading={busy === v.version} onClick={async () => {
                  setBusy(v.version);
                  try { await api.post(`/agent-builder/agents/${agent.id}/versions/${v.version}/restore`); await refresh(); toast.success(`Restored version ${v.version} as a new version`); }
                  catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
                }}>
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />Restore
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export function RunsPanel({ agentId }: { agentId: string }) {
  const runs = useAgentRuns(agentId);
  return (
    <Card className="p-5">
      <h2 className="mb-3 font-display text-base">Runs</h2>
      {runs.isLoading ? <Skeleton className="h-16 w-full" /> : !runs.data?.length ? (
        <p className="text-sm text-fg-muted">No runs yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {runs.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                {r.task ? <Link href={`/agents/${r.id}`} className="block truncate font-medium hover:underline">{r.task}</Link> : <span className="block text-fg-muted">Run by {r.userName}</span>}
                <span className="block text-xs text-fg-subtle">{r.userName} · {timeAgo(r.createdAt)}{r.version ? ` · version ${r.version}` : ''}</span>
              </span>
              <RunStatusBadge status={r.status as Parameters<typeof RunStatusBadge>[0]['status']} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
