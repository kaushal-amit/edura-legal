'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Globe2, History, RotateCcw, Send, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { CUSTOM_AGENT_SHARE_LEVELS, type CustomAgentDTO } from '@edura/shared';
import { Badge, Button, Card, Skeleton } from '@/components/ui';
import { RunStatusBadge } from '@/components/agents/status';
import { timeAgo } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { agentKeys, useAgentRuns, useAgentVersions } from './hooks';
import { SharePanel } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P
import { useRunGuardrailSummaries } from '@/components/guardrails-p11/hooks'; // Phase 11 — B5
import { GuardrailStatusChip } from '@/components/guardrails-p11/RunGuardrails';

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
  const t = useTranslations('agentBuilder.panels');
  const tc = useTranslations('agentBuilder.common');
  const me = useMe();
  const refresh = useRefresh(agent.id);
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
          <h2 className="flex items-center gap-2 font-display text-base"><UserPlus className="h-4 w-4" aria-hidden />{t('peopleWithAccess')}</h2>
          <p className="text-sm text-fg-muted">{t('shareHint')}</p>
        </div>
        {/* Phase 8 — P: the shared picker (a person, a group, or everyone in the workspace — admins only, as that is like publishing). */}
        {agent.canManage ? (
          <>
            <ul className="divide-y divide-border rounded-lg border border-border">
              <li className="flex items-center justify-between gap-3 px-3 py-2 text-sm"><span>{agent.ownerName}</span><Badge>{t('owner')}</Badge></li>
            </ul>
            <SharePanel resourceType="custom_agent" resourceId={agent.id} onChanged={() => void refresh()} />
            <p className="text-xs text-fg-subtle">{CUSTOM_AGENT_SHARE_LEVELS.map((l) => `${tc('level.' + l)}: ${tc('levelHint.' + l)}`).join(' · ')}.</p>
          </>
        ) : <p className="text-sm text-fg-muted">{t('onlyFullAccess')}</p>}
      </Card>

      <Card className="space-y-3 p-5">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base"><Globe2 className="h-4 w-4" aria-hidden />{t('publishTitle')}</h2>
          <p className="text-sm text-fg-muted">{t('publishHint')} {admin ? t('publishAdmin') : t('publishNonAdmin')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={agent.publishStatus === 'approved' ? 'positive' : agent.publishStatus === 'pending' ? 'caution' : agent.publishStatus === 'rejected' ? 'negative' : 'neutral'}>{tc('publish.' + agent.publishStatus)}</Badge>
          {agent.visibility === 'published' && agent.approvedVersion && <span className="text-fg-muted">{agent.approvedVersion !== agent.version ? t('membersRunLatest', { approved: agent.approvedVersion, latest: agent.version }) : t('membersRun', { approved: agent.approvedVersion })}</span>}
        </div>
        {agent.canManage && (
          <div className="flex flex-wrap gap-2">
            {!publishedCurrent && agent.publishStatus !== 'pending' && !agent.archived && (
              <Button loading={busy === 'publish'} onClick={() => void act('publish', () => api.post(`/agent-builder/agents/${agent.id}/publish`), admin ? t('published') : t('sentForApproval'))}>
                <Send className="h-4 w-4" aria-hidden />{agent.visibility === 'published' ? t('publishVersion', { version: agent.version }) : admin ? t('publish') : t('requestPublishing')}
              </Button>
            )}
            {(agent.visibility === 'published' || agent.publishStatus === 'pending') && (
              <Button variant="secondary" loading={busy === 'unpublish'} onClick={() => void act('unpublish', () => api.post(`/agent-builder/agents/${agent.id}/unpublish`), agent.publishStatus === 'pending' && agent.visibility !== 'published' ? t('requestWithdrawn') : t('unpublished'))}>
                {agent.publishStatus === 'pending' && agent.visibility !== 'published' ? t('withdrawRequest') : t('unpublish')}
              </Button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

export function VersionsPanel({ agent }: { agent: CustomAgentDTO }) {
  const t = useTranslations('agentBuilder.panels');
  const versions = useAgentVersions(agent.id);
  const refresh = useRefresh(agent.id);
  const [busy, setBusy] = useState<number | null>(null);
  return (
    <Card className="p-5">
      <h2 className="mb-3 flex items-center gap-2 font-display text-base"><History className="h-4 w-4" aria-hidden />{t('versions')}</h2>
      <p className="mb-3 text-sm text-fg-muted">{t('versionsHint')}</p>
      {versions.isLoading ? <Skeleton className="h-20 w-full" /> : (
        <ol className="divide-y divide-border rounded-lg border border-border">
          {(versions.data ?? []).map((v) => (
            <li key={v.version} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium">{t('versionN', { version: v.version })}</span>
                {v.current && <Badge tone="accent" className="ml-2">{t('current')}</Badge>}
                {agent.approvedVersion === v.version && <Badge tone="positive" className="ml-2">{t('publishedBadge')}</Badge>}
                <span className="block text-xs text-fg-subtle">{timeAgo(v.savedAt)}{v.savedByName ? ` · ${v.savedByName}` : ''}{v.note ? ` · ${v.note}` : ''}</span>
              </span>
              {!v.current && agent.canEdit && (
                <Button size="sm" variant="ghost" loading={busy === v.version} onClick={async () => {
                  setBusy(v.version);
                  try { await api.post(`/agent-builder/agents/${agent.id}/versions/${v.version}/restore`); await refresh(); toast.success(t('restored', { version: v.version })); }
                  catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
                }}>
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />{t('restore')}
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
  const t = useTranslations('agentBuilder.panels');
  const runs = useAgentRuns(agentId);
  // Phase 11 — B5: guardrail outcome of each run.
  const guard = useRunGuardrailSummaries((runs.data ?? []).slice(0, 100).map((r) => r.id));
  const guardOf = new Map((guard.data ?? []).map((g) => [g.runId, g]));
  return (
    <Card className="p-5">
      <h2 className="mb-3 font-display text-base">{t('runs')}</h2>
      {runs.isLoading ? <Skeleton className="h-16 w-full" /> : !runs.data?.length ? (
        <p className="text-sm text-fg-muted">{t('noRuns')}</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {runs.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                {r.task ? <Link href={`/agents/${r.id}`} className="block truncate font-medium hover:underline">{r.task}</Link> : <span className="block text-fg-muted">{t('runBy', { name: r.userName })}</span>}
                <span className="block text-xs text-fg-subtle">{r.userName} · {timeAgo(r.createdAt)}{r.version ? ` · ${t('versionLower', { version: r.version })}` : ''}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {guardOf.get(r.id) && <GuardrailStatusChip status={guardOf.get(r.id)!.status} />}
                <RunStatusBadge status={r.status as Parameters<typeof RunStatusBadge>[0]['status']} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
