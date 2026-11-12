'use client';
// Phase 2 — owned by the Connectors agent.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Lock, MoreHorizontal, Pencil, Plug, Plus, RefreshCw, Trash2, XCircle } from 'lucide-react';
import type { ConnectorDTO, ConnectorTestResultDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Menu, MenuContent, MenuItem, MenuTrigger, Skeleton } from '@/components/ui';
import { ConnectorDialog } from '@/components/connectors/ConnectorDialog';
import { ConnectorToolTable } from '@/components/connectors/ConnectorToolTable';
import { SectionHeading } from './ProfileMemory';

const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function ConnectorsSection() {
  const t = useTranslations('settingsL.connectors');
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['connectors'], queryFn: () => api.get<ConnectorDTO[]>('/connectors') });
  const [editing, setEditing] = useState<ConnectorDTO | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [removing, setRemoving] = useState<ConnectorDTO | null>(null);
  const [results, setResults] = useState<Record<string, ConnectorTestResultDTO>>({});

  const test = useMutation({
    mutationFn: (id: string) => api.post<ConnectorTestResultDTO>(`/connectors/${id}/test`),
    onSuccess: (r) => {
      setResults((m) => ({ ...m, [r.connector.id]: r }));
      qc.invalidateQueries({ queryKey: ['connectors'] });
      if (r.ok) toast.success(t('connectedFound', { count: r.connector.tools.length }));
      else toast.error(t('connectionFailed', { error: r.error ?? t('unknownError') }));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/connectors/${id}`),
    onSuccess: () => { toast.success(t('removed')); setRemoving(null); qc.invalidateQueries({ queryKey: ['connectors'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (c: ConnectorDTO) => api.patch<ConnectorDTO>(`/connectors/${c.id}`, { enabled: !c.enabled }),
    onSuccess: (c) => { toast.success(c.enabled ? t('enabledToast') : t('disabledToast')); qc.invalidateQueries({ queryKey: ['connectors'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openNew = () => { setEditing(null); setDialogOpen(true); };

  return (
    <section>
      <SectionHeading
        title={t('title')}
        description={t('description', { pattern: 'mcp__<connector>__<tool>' })}
        actions={<Button onClick={openNew}><Plus className="h-4 w-4" /> {t('add')}</Button>}
      />

      {list.isLoading && <div className="space-y-3"><Skeleton className="h-28 rounded-lg" /><Skeleton className="h-28 rounded-lg" /></div>}
      {list.isError && <EmptyState title={t('loadError')} description={errorMessage(list.error)} action={<Button variant="outline" onClick={() => list.refetch()}>{t('retry')}</Button>} />}
      {list.data && list.data.length === 0 && (
        <Card>
          <EmptyState
            icon={<Plug className="h-8 w-8" />}
            title={t('emptyTitle')}
            description={t('emptyDescription')}
            action={<Button onClick={openNew}><Plus className="h-4 w-4" /> {t('add')}</Button>}
          />
        </Card>
      )}

      <div className="flex flex-col gap-4">
        {list.data?.map((c) => {
          const r = results[c.id];
          const testing = test.isPending && test.variables === c.id;
          return (
            <Card key={c.id} className="overflow-hidden">
              <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-lg leading-tight">{c.name}</h3>
                    <Badge tone={c.enabled ? 'positive' : 'neutral'}>{c.enabled ? t('enabled') : t('disabled')}</Badge>
                    {c.hasAuth && <Badge><Lock className="h-3 w-3" /> {t('authStored')}</Badge>}
                    {c.lastError ? <Badge tone="negative">{t('lastTestFailed')}</Badge> : c.lastTestedAt ? <Badge tone="accent">{t('toolsBadge', { count: c.tools.length })}</Badge> : <Badge tone="caution">{t('notTested')}</Badge>}
                  </div>
                  <p className="mt-1 truncate font-mono text-xs text-fg-subtle" title={c.url}>{c.url}</p>
                  <p className="mt-0.5 text-xs text-fg-subtle">{t.rich('slug', { slug: c.slug, code: (chunks) => <code>{chunks}</code> })}{c.lastTestedAt && <> · {t('tested', { date: fmt(c.lastTestedAt) })}</>}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button variant="secondary" size="sm" onClick={() => test.mutate(c.id)} loading={testing}>
                    {!testing && <RefreshCw className="h-3.5 w-3.5" />} {t('testConnection')}
                  </Button>
                  <Menu>
                    <MenuTrigger asChild>
                      <Button variant="ghost" size="icon" aria-label={t('moreActions', { name: c.name })}><MoreHorizontal className="h-4 w-4" /></Button>
                    </MenuTrigger>
                    <MenuContent align="end">
                      <MenuItem onSelect={() => { setEditing(c); setDialogOpen(true); }}><Pencil className="h-3.5 w-3.5" /> {t('edit')}</MenuItem>
                      <MenuItem onSelect={() => toggle.mutate(c)}><Plug className="h-3.5 w-3.5" /> {c.enabled ? t('disable') : t('enable')}</MenuItem>
                      <MenuItem danger onSelect={() => setRemoving(c)}><Trash2 className="h-3.5 w-3.5" /> {t('remove')}</MenuItem>
                    </MenuContent>
                  </Menu>
                </div>
              </div>

              {(r || c.lastError) && (
                <div
                  role="status"
                  className={`mx-4 mb-3 flex items-start gap-2 rounded-md px-3 py-2 text-[13px] ${(r ? r.ok : !c.lastError) ? 'bg-positive-soft text-positive' : 'bg-negative-soft text-negative'}`}
                >
                  {(r ? r.ok : !c.lastError) ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" />}
                  <span className="min-w-0 break-words">
                    {r
                      ? r.ok ? t('connectedIn', { ms: r.durationMs, count: r.connector.tools.length }) : (r.error ?? t('connectionFailedShort'))
                      : c.lastError}
                  </span>
                </div>
              )}

              <ConnectorToolTable connector={c} />
            </Card>
          );
        })}
      </div>

      <ConnectorDialog open={dialogOpen} onOpenChange={setDialogOpen} connector={editing} onSaved={(c) => { if (!editing) test.mutate(c.id); }} />

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent title={t('removeTitle', { name: removing?.name ?? t('connectorFallback') })} description={t('removeDescription')}>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setRemoving(null)}>{t('cancel')}</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>{t('removeConnector')}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
