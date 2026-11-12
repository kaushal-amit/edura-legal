'use client';
// Phase 11 — B2: Settings → Connected assistants. Members see and disconnect the MCP clients they approved;
// admins also see every member's connections and can revoke any of them.
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Bot, Unplug } from 'lucide-react';
import type { McpGrantDTO, McpSettingsDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import {
  Avatar, Badge, Button, Card, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Notice, SettingsSection, Skeleton,
} from '@/components/ui';
import { fmtDateTime, fmtRelative } from '@/components/developer/shared';
import { MCP_SETTINGS_KEY } from './McpServerSection';

const MINE = ['mcp-server', 'grants', 'mine'];
const ALL = ['mcp-server', 'grants', 'all'];

function GrantList({ grants, showUser, onRevoke }: { grants: McpGrantDTO[]; showUser: boolean; onRevoke: (g: McpGrantDTO) => void }) {
  const t = useTranslations('mcpServer.assistants');
  return (
    <Card>
      <ul className="divide-y divide-border">
        {grants.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            {showUser ? <Avatar name={g.user.name} size="sm" /> : <Bot className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />}
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{g.client.name}</span>
                {g.scopes.map((s) => <Badge key={s} tone="neutral">{t(s === 'edura.vault' ? 'scope_vault' : 'scope_assist')}</Badge>)}
              </p>
              <p className="text-xs text-fg-muted">
                {showUser && <>{g.mine ? t('you') : `${g.user.name} · ${g.user.email}`} · </>}
                {t('connected', { date: fmtDateTime(g.createdAt) })} · {g.lastUsedAt ? t('lastUsed', { date: fmtRelative(g.lastUsedAt) }) : t('neverUsed')}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onRevoke(g)} aria-label={`${t('revoke')} ${g.client.name}`}>
              <Unplug className="h-3.5 w-3.5" />{t('revoke')}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function ConnectedAssistantsSection() {
  const t = useTranslations('mcpServer.assistants');
  const me = useMe();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<McpGrantDTO | null>(null);
  const guest = me.data?.role === 'guest';
  const admin = !!me.data && isAdminRole(me.data.role);
  const settings = useQuery({ queryKey: MCP_SETTINGS_KEY, queryFn: () => api.get<McpSettingsDTO>('/mcp-server/settings'), enabled: !!me.data && !guest });
  const mine = useQuery({ queryKey: MINE, queryFn: () => api.get<McpGrantDTO[]>('/mcp-server/grants'), enabled: !!me.data && !guest });
  const all = useQuery({ queryKey: ALL, queryFn: () => api.get<McpGrantDTO[]>('/mcp-server/grants?all=1'), enabled: admin });

  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/mcp-server/grants/${id}`),
    onSuccess: () => {
      toast.success(t('revoked'));
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ['mcp-server', 'grants'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (me.isLoading) return <Skeleton className="h-40" />;
  if (guest) {
    return <SettingsSection title={t('title')}><Notice tone="neutral">{t('guestBlocked')}</Notice></SettingsSection>;
  }
  const others = (all.data ?? []).filter((g) => !g.mine);

  return (
    <div className="flex flex-col gap-10">
      <SettingsSection
        title={t('title')}
        description={t('description')}
        actions={<Link href="/settings?tab=mcp" className="text-ui font-medium text-accent hover:underline">{t('howTo')}</Link>}
      >
        {settings.data && !settings.data.enabled && <Notice tone="neutral">{t('disabled')}</Notice>}
        {mine.isLoading && <Skeleton className="h-20" />}
        {mine.isError && <ErrorState compact onRetry={() => void mine.refetch()} description={errorMessage(mine.error)} />}
        {mine.data && mine.data.length === 0 && (
          <Card><EmptyState compact icon={<Bot className="h-5 w-5" />} title={t('emptyTitle')} description={t('emptyDescription')} /></Card>
        )}
        {mine.data && mine.data.length > 0 && <GrantList grants={mine.data} showUser={false} onRevoke={setConfirm} />}
      </SettingsSection>

      {admin && (
        <SettingsSection title={t('adminTitle')} description={t('adminDescription')}>
          {all.isLoading && <Skeleton className="h-20" />}
          {all.data && others.length === 0 && (
            <Card><EmptyState compact icon={<Bot className="h-5 w-5" />} title={t('adminEmpty')} /></Card>
          )}
          {others.length > 0 && <GrantList grants={others} showUser onRevoke={setConfirm} />}
        </SettingsSection>
      )}

      <Dialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        {confirm && (
          <DialogContent title={t('revokeTitle')} description={t('revokeConfirm', { client: confirm.client.name })}>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setConfirm(null)}>{t('cancel')}</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(confirm.id)}>{t('revoke')}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
