'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Download, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { CustomAgentOversightDTO } from '@edura/shared';
import { Button, Card, Dialog, DialogContent, EmptyState, Field, SettingsSection, Skeleton, StatusDot, Textarea, buttonVariants } from '@/components/ui';
import { ErrorNote, timeAgo } from '@/components/vault/shared';
import { agentKeys, useApprovals } from '@/components/agent-builder/hooks';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';

/** Settings → Agent approvals: the publish queue and an oversight list of every custom agent (admins). */
export function AgentApprovalsSection() {
  const t = useTranslations('settingsL.agentApprovals');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const rows = useApprovals(admin);
  const [reviewing, setReviewing] = useState<{ row: CustomAgentOversightDTO; decision: 'approve' | 'reject' } | null>(null);

  if (me.data && !admin) return <p className="text-sm text-fg-muted">{t('adminOnly')}</p>;
  if (rows.isLoading || !me.data) return <div className="space-y-2"><Skeleton className="h-20 w-full" /><Skeleton className="h-40 w-full" /></div>;
  if (rows.isError) return <ErrorNote error={rows.error} onRetry={() => rows.refetch()} />;
  const pending = (rows.data ?? []).filter((r) => r.publishStatus === 'pending');

  return (
    <div className="space-y-10">
      <SettingsSection title={t('waitingTitle')} description={t('waitingDescription')}>
        {pending.length === 0 ? (
          <Card><EmptyState compact title={t('nothingTitle')} description={t('nothingDescription')} /></Card>
        ) : (
          <ul className="space-y-2">
            {pending.map((r) => (
              <li key={r.id}>
                <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <Link href={`/agents/builder/${r.id}`} className="font-medium hover:underline">{r.name}</Link>
                    <p className="text-xs text-fg-subtle">@{r.handle} · {r.ownerName} · {t('versionN', { version: r.version })}{r.requestedAt ? ` · ${t('requestedAgo', { when: timeAgo(r.requestedAt) })}` : ''}{r.approvedVersion ? ` · ${t('versionLive', { version: r.approvedVersion })}` : ''}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setReviewing({ row: r, decision: 'reject' })}><X className="h-3.5 w-3.5" aria-hidden />{t('reject')}</Button>
                    <Button size="sm" onClick={() => setReviewing({ row: r, decision: 'approve' })}><Check className="h-3.5 w-3.5" aria-hidden />{t('approve')}</Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection
        title={t('allTitle')}
        description={t('allDescription')}
        actions={(
          <a href="/api/agent-builder/approvals/export.csv" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
            <Download className="h-4 w-4" aria-hidden />{t('exportCsv')}
          </a>
        )}
      >
        {!rows.data?.length ? (
          <Card><EmptyState compact title={t('noAgentsTitle')} description={t('noAgentsDescription')} /></Card>
        ) : (
          <TableContainer>
            <Table className="min-w-[720px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('colAgent')}</TableHead>
                  <TableHead>{t('colOwner')}</TableHead>
                  <TableHead>{t('colStatus')}</TableHead>
                  <TableHead numeric>{t('colShares')}</TableHead>
                  <TableHead numeric>{t('colRuns')}</TableHead>
                  <TableHead>{t('colLastRun')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.data.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Link href={`/agents/builder/${r.id}`} className="font-medium hover:underline">{r.name}</Link>
                      <span className="block text-xs text-fg-subtle">@{r.handle} · v{r.version}{r.archived ? ` · ${t('archived')}` : ''}</span>
                    </TableCell>
                    <TableCell><span className="block">{r.ownerName}</span><span className="block text-xs text-fg-subtle">{r.ownerEmail}</span></TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-x-3 gap-y-1">
                        <StatusDot tone={r.visibility === 'published' ? 'positive' : 'neutral'} label={t(`visibility.${r.visibility}`)} />
                        {r.publishStatus !== 'draft' && <StatusDot tone={r.publishStatus === 'pending' ? 'caution' : r.publishStatus === 'rejected' ? 'negative' : 'positive'} label={t(`publish.${r.publishStatus}`)} />}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.shares}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.runs}</TableCell>
                    <TableCell className="text-fg-muted">{r.lastRunAt ? timeAgo(r.lastRunAt) : '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </SettingsSection>

      {reviewing && <ReviewDialog row={reviewing.row} decision={reviewing.decision} onClose={() => setReviewing(null)} />}
    </div>
  );
}

function ReviewDialog({ row, decision, onClose }: { row: CustomAgentOversightDTO; decision: 'approve' | 'reject'; onClose: () => void }) {
  const t = useTranslations('settingsL.agentApprovals');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      await api.post(`/agent-builder/approvals/${row.id}`, { decision, ...(note.trim() ? { note: note.trim() } : {}) });
      await Promise.all([qc.invalidateQueries({ queryKey: agentKeys.approvals }), qc.invalidateQueries({ queryKey: ['agent-builder'] })]);
      toast.success(decision === 'approve' ? t('published', { name: row.name }) : t('rejected'));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent
        title={decision === 'approve' ? t('publishTitle', { name: row.name }) : t('rejectTitle', { name: row.name })}
        description={decision === 'approve' ? t('publishDescription', { version: row.version }) : t('rejectDescription')}
      >
        <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Field label={t('noteLabel')} htmlFor="ab-review-note">
            <Textarea id="ab-review-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" variant={decision === 'approve' ? 'primary' : 'danger'} loading={busy}>{decision === 'approve' ? t('approveAndPublish') : t('reject')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
