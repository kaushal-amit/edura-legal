'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Download, X } from 'lucide-react';
import { toast } from 'sonner';
import type { CustomAgentOversightDTO } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Skeleton, Textarea } from '@/components/ui';
import { ErrorNote, timeAgo } from '@/components/vault/shared';
import { PUBLISH_LABEL, VISIBILITY_LABEL, agentKeys, useApprovals } from '@/components/agent-builder/hooks';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';

/** Settings → Agent approvals: the publish queue and an oversight list of every custom agent (admins). */
export function AgentApprovalsSection() {
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const rows = useApprovals(admin);
  const [reviewing, setReviewing] = useState<{ row: CustomAgentOversightDTO; decision: 'approve' | 'reject' } | null>(null);

  if (me.data && !admin) return <p className="text-sm text-fg-muted">Only workspace admins can review agents.</p>;
  if (rows.isLoading || !me.data) return <div className="space-y-2"><Skeleton className="h-20 w-full" /><Skeleton className="h-40 w-full" /></div>;
  if (rows.isError) return <ErrorNote error={rows.error} onRetry={() => rows.refetch()} />;
  const pending = (rows.data ?? []).filter((r) => r.publishStatus === 'pending');

  return (
    <div className="space-y-6">
      <section aria-labelledby="ab-queue" className="space-y-3">
        <div>
          <h2 id="ab-queue" className="font-display text-lg">Waiting for approval</h2>
          <p className="text-sm text-fg-muted">Publishing makes an agent available to every member. Approval covers the version shown; later edits need a new request.</p>
        </div>
        {pending.length === 0 ? (
          <Card><EmptyState title="Nothing to review" description="Publish requests from agent owners appear here." /></Card>
        ) : (
          <ul className="space-y-2">
            {pending.map((r) => (
              <li key={r.id}>
                <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <Link href={`/agents/builder/${r.id}`} className="font-medium hover:underline">{r.name}</Link>
                    <p className="text-xs text-fg-subtle">@{r.handle} · {r.ownerName} · version {r.version}{r.requestedAt ? ` · requested ${timeAgo(r.requestedAt)}` : ''}{r.approvedVersion ? ` · version ${r.approvedVersion} is live` : ''}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setReviewing({ row: r, decision: 'reject' })}><X className="h-3.5 w-3.5" aria-hidden />Reject</Button>
                    <Button size="sm" onClick={() => setReviewing({ row: r, decision: 'approve' })}><Check className="h-3.5 w-3.5" aria-hidden />Approve</Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ab-oversight" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="ab-oversight" className="font-display text-lg">All agents</h2>
            <p className="text-sm text-fg-muted">Every custom agent in the workspace, with its owner and use.</p>
          </div>
          <a href="/api/agent-builder/approvals/export.csv" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-border px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            <Download className="h-4 w-4" aria-hidden />Export CSV
          </a>
        </div>
        {!rows.data?.length ? (
          <Card><EmptyState title="No custom agents yet" description="Agents members build in Agents → Builder appear here." /></Card>
        ) : (
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-subtle">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Agent</th>
                  <th scope="col" className="px-3 py-2 font-medium">Owner</th>
                  <th scope="col" className="px-3 py-2 font-medium">Status</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Shares</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Runs</th>
                  <th scope="col" className="px-3 py-2 font-medium">Last run</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.data.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2">
                      <Link href={`/agents/builder/${r.id}`} className="font-medium hover:underline">{r.name}</Link>
                      <span className="block text-xs text-fg-subtle">@{r.handle} · v{r.version}{r.archived ? ' · archived' : ''}</span>
                    </td>
                    <td className="px-3 py-2"><span className="block">{r.ownerName}</span><span className="block text-xs text-fg-subtle">{r.ownerEmail}</span></td>
                    <td className="px-3 py-2">
                      <span className="flex flex-wrap gap-1">
                        <Badge tone={r.visibility === 'published' ? 'positive' : 'neutral'}>{VISIBILITY_LABEL[r.visibility]}</Badge>
                        {r.publishStatus !== 'draft' && <Badge tone={r.publishStatus === 'pending' ? 'caution' : r.publishStatus === 'rejected' ? 'negative' : 'positive'}>{PUBLISH_LABEL[r.publishStatus]}</Badge>}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.shares}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.runs}</td>
                    <td className="px-3 py-2 text-fg-muted">{r.lastRunAt ? timeAgo(r.lastRunAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>

      {reviewing && <ReviewDialog row={reviewing.row} decision={reviewing.decision} onClose={() => setReviewing(null)} />}
    </div>
  );
}

function ReviewDialog({ row, decision, onClose }: { row: CustomAgentOversightDTO; decision: 'approve' | 'reject'; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      await api.post(`/agent-builder/approvals/${row.id}`, { decision, ...(note.trim() ? { note: note.trim() } : {}) });
      await Promise.all([qc.invalidateQueries({ queryKey: agentKeys.approvals }), qc.invalidateQueries({ queryKey: ['agent-builder'] })]);
      toast.success(decision === 'approve' ? `${row.name} is published` : 'Request rejected');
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
        title={decision === 'approve' ? `Publish ${row.name}?` : `Reject ${row.name}?`}
        description={decision === 'approve' ? `Version ${row.version} becomes available to every member of the workspace.` : 'The owner is told, and can change the agent and ask again.'}
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Field label="Note to the owner (optional)" htmlFor="ab-review-note">
            <Textarea id="ab-review-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant={decision === 'approve' ? 'primary' : 'danger'} loading={busy}>{decision === 'approve' ? 'Approve and publish' : 'Reject'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
