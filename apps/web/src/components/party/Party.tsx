'use client';
// Phase 14 — P1: "We act for". The chip on contract, matter and thread headers, the edit dialog (detected parties as
// options), the one-time contract prompt, and the role select used by the matter and upload forms.
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Scale, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { PARTY_ROLES, type FindingStance, type PartyContextDTO, type PartyRole, type PartyResourceKind } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Input, Select } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

export const partyQueryKey = (kind: PartyResourceKind, id: string) => ['party', kind, id] as const;

export function usePartyContext(kind: PartyResourceKind, id: string | null | undefined) {
  return useQuery({
    queryKey: partyQueryKey(kind, id ?? ''),
    queryFn: () => api.get<PartyContextDTO>(kind === 'workspace' ? '/party/workspace' : `/party/${kind}/${id}`),
    enabled: !!id, retry: false, staleTime: 30_000,
  });
}

/** "Customer" / the free-text role (translated role names). */
export function useRoleLabel() {
  const t = useTranslations('partyP14');
  return (role: PartyRole | null | undefined, other?: string | null) =>
    !role ? '' : role === 'other' ? (other?.trim() || t('roles.other')) : t(`roles.${role}`);
}

/** Native select of the roles (spread FormField control props onto it). */
export function RoleSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const t = useTranslations('partyP14');
  return (
    <Select {...props}>
      <option value="">{t('roleNone')}</option>
      {PARTY_ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
    </Select>
  );
}

/** "Acting for: X (Customer)" — click to change (contracts and matters the caller can edit). */
export function PartyChip({ kind, id, className }: { kind: 'contract' | 'matter' | 'thread'; id: string; className?: string }) {
  const t = useTranslations('partyP14');
  const roleLabel = useRoleLabel();
  const q = usePartyContext(kind, id);
  const [open, setOpen] = useState(false);
  const c = q.data;
  if (!c) return null;
  const a = c.actingFor;
  if (kind === 'thread' && !a && !c.contractId && !c.matterId) return null;
  const r = a ? roleLabel(a.role, a.roleOther) : '';
  const label = a ? (r ? t('actingForRole', { name: a.name, role: r }) : t('actingFor', { name: a.name })) : (kind === 'thread' ? t('threadNeutral') : t('notSet'));
  const title = a ? t(`source.${a.source}`) : t('neutralHint');
  const body = (
    <Badge tone={a ? 'accent' : 'caution'} className={cn('max-w-[260px] gap-1 truncate', className)} title={title}>
      <Scale className="h-3 w-3 shrink-0" /><span className="truncate">{label}</span>
    </Badge>
  );
  if (kind === 'thread') {
    const href = !a && c.contractId ? `/contracts/${c.contractId}` : !a && c.matterId ? `/matters/${c.matterId}` : null;
    return href ? <Link href={href} className="shrink-0 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" title={t('setItThere')}>{body}</Link> : <span className="hidden shrink-0 sm:inline-flex">{body}</span>;
  }
  if (!c.canEdit) return body;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={t('change')} className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">{body}</button>
      {open && <PartyDialog kind={kind} id={id} ctx={c} open onOpenChange={setOpen} />}
    </>
  );
}

const OTHER = '__other__';
const schema = z.object({
  pick: z.string(),
  name: z.string().trim().max(200),
  role: z.string(),
  roleOther: z.string().trim().max(80),
});

/** Edit the party of a contract / matter / the workspace default. Contracts offer the detected parties. */
export function PartyDialog({ kind, id, ctx, open, onOpenChange, initialPick }: {
  kind: 'contract' | 'matter' | 'workspace'; id: string; ctx: PartyContextDTO; open: boolean; onOpenChange: (v: boolean) => void; initialPick?: string;
}) {
  const t = useTranslations('partyP14');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const detected = ctx.detectedParties ?? [];
  const cur = ctx.own ?? (ctx.actingFor ? { name: ctx.actingFor.name, role: ctx.actingFor.role, roleOther: ctx.actingFor.roleOther } : null);
  const curName = initialPick ?? cur?.name ?? '';
  const inDetected = detected.some((d) => d.name === curName);
  const form = useZodForm(schema, {
    defaultValues: {
      pick: detected.length ? (inDetected ? curName : curName ? OTHER : detected[0]!.name) : OTHER,
      name: inDetected ? '' : curName, role: cur?.role ?? (detected.find((d) => d.name === curName)?.label.toLowerCase() as PartyRole | undefined ?? ''),
      roleOther: cur?.roleOther ?? '',
    },
  });
  const pick = form.watch('pick');
  const role = form.watch('role');
  const save = useMutation({
    mutationFn: (body: { name: string; role: string | null; roleOther: string }) =>
      api.put<PartyContextDTO>(kind === 'workspace' ? '/party/workspace' : `/party/${kind}/${id}`, body),
    onSuccess: (d) => {
      qc.setQueryData(partyQueryKey(kind, id), d);
      void qc.invalidateQueries({ queryKey: ['party'] });
      if (kind === 'contract') void qc.invalidateQueries({ queryKey: ['contract-p7', id] });
      toast.success(kind === 'contract' ? t('savedContract') : t('saved'));
      onOpenChange(false);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const submit = (v: z.output<typeof schema>) => {
    const name = v.pick && v.pick !== OTHER ? v.pick : v.name;
    const r = (PARTY_ROLES as readonly string[]).includes(v.role) ? v.role : null;
    return save.mutateAsync({ name, role: r, roleOther: r === 'other' ? v.roleOther : '' }).catch(() => undefined);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('dialogTitle')} description={t(`dialogDesc.${kind}`)}>
        <Form form={form} onSubmit={submit} className="space-y-4">
          {detected.length > 0 && (
            <FormField form={form} name="pick" label={t('detected')}>
              {(f) => (
                <Select {...f} className="w-full">
                  {detected.map((d) => <option key={d.name} value={d.name}>{d.label ? `${d.name} (${d.label})` : d.name}</option>)}
                  <option value={OTHER}>{t('otherName')}</option>
                </Select>
              )}
            </FormField>
          )}
          {(pick === OTHER || !detected.length) && (
            <FormField form={form} name="name" label={kind === 'workspace' ? t('entityName') : t('partyName')} hint={kind === 'matter' ? t('matterNameHint', { client: ctx.clientName || '—' }) : t('partyNameHint')}>
              {(f) => <Input maxLength={200} autoFocus {...f} />}
            </FormField>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField form={form} name="role" label={t('role')}>{(f) => <RoleSelect {...f} className="w-full" />}</FormField>
            {role === 'other' && <FormField form={form} name="roleOther" label={t('roleOther')}>{(f) => <Input maxLength={80} {...f} />}</FormField>}
          </div>
          <FormRootError form={form} />
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            {ctx.own && (
              <Button type="button" variant="ghost" className="mr-auto" loading={save.isPending}
                onClick={() => save.mutate({ name: '', role: null, roleOther: '' })}>{t('clear')}</Button>
            )}
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{tc('save')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Asks once (non-blocking) who we act for on a contract: detected parties as one-click answers, or confirm a party
 * inherited from the matter / workspace. "Not now" dismisses it for good; the header chip still allows changes.
 */
export function ContractPartyPrompt({ contractId }: { contractId: string }) {
  const t = useTranslations('partyP14');
  const roleLabel = useRoleLabel();
  const qc = useQueryClient();
  const q = usePartyContext('contract', contractId);
  const [dialog, setDialog] = useState<string | null>(null);
  const put = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.put<PartyContextDTO>(`/party/contract/${contractId}`, body),
    onSuccess: (d, body) => {
      qc.setQueryData(partyQueryKey('contract', contractId), d);
      void qc.invalidateQueries({ queryKey: ['contract-p7', contractId] });
      if (!body.dismiss) toast.success(t('savedContract'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const c = q.data;
  if (!c || !c.canEdit || c.confirmed || c.promptDismissed) return null;
  const a = c.actingFor;
  const asRole = (label: string): PartyRole | null => (PARTY_ROLES as readonly string[]).includes(label.toLowerCase()) ? label.toLowerCase() as PartyRole : null;
  return (
    <div role="region" aria-label={t('promptTitle')} className="mb-4 flex flex-col gap-2 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2.5 sm:flex-row sm:items-center">
      <Scale className="hidden h-4 w-4 shrink-0 text-accent sm:block" />
      <div className="min-w-0 flex-1 text-ui">
        <div className="font-medium">{a ? t('promptConfirmTitle', { name: a.name }) : t('promptTitle')}</div>
        <div className="text-xs text-fg-muted">{a ? t('promptConfirmBody', { source: t(`source.${a.source}`) }) : t('promptBody')}</div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {a ? (
          <>
            <Button size="sm" loading={put.isPending} onClick={() => put.mutate({ name: a.name, role: a.role, roleOther: a.roleOther })}>
              {t('confirm')}{a.role ? ` · ${roleLabel(a.role, a.roleOther)}` : ''}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDialog('')}>{t('change')}</Button>
          </>
        ) : (
          <>
            {c.detectedParties.slice(0, 3).map((d) => (
              <Button key={d.name} size="sm" variant="secondary" className="max-w-[220px]" loading={put.isPending}
                onClick={() => put.mutate({ name: d.name, role: asRole(d.label), roleOther: '' })}>
                <span className="truncate">{d.label ? `${d.name} (${d.label})` : d.name}</span>
              </Button>
            ))}
            <Button size="sm" variant="secondary" onClick={() => setDialog('')}>{c.detectedParties.length ? t('otherParty') : t('setParty')}</Button>
          </>
        )}
        <Button size="sm" variant="ghost" aria-label={t('notNow')} onClick={() => put.mutate({ name: '', role: null, roleOther: '', dismiss: true })}>
          <X className="h-3.5 w-3.5 sm:hidden" /><span className="hidden sm:inline">{t('notNow')}</span>
        </Button>
      </div>
      {dialog !== null && <PartyDialog kind="contract" id={contractId} ctx={c} open onOpenChange={(v) => !v && setDialog(null)} />}
    </div>
  );
}

const STANCE_TONE: Record<FindingStance, 'positive' | 'neutral' | 'negative' | 'info'> = {
  favourable: 'positive', balanced: 'neutral', unfavourable: 'negative', unknown: 'info',
};

/** "Unfavourable to us" / "Neutral review" on a finding. */
export function StanceBadge({ stance, actingFor, className }: { stance?: FindingStance | null; actingFor?: string | null; className?: string }) {
  const t = useTranslations('partyP14');
  if (!stance) return null;
  return (
    <Badge tone={STANCE_TONE[stance]} className={className} title={actingFor ? t('assessedFor', { name: actingFor }) : t('neutralHint')}>
      {t(`stance.${stance}`)}
    </Badge>
  );
}
