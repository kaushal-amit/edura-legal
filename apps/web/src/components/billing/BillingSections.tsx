'use client';
// Phase 11 — B1: Settings → Plan & billing: seats, credits & usage, invoices and billing details.
import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Coins, Download, ExternalLink, Receipt } from 'lucide-react';
import { z } from 'zod';
import type { BillingAccountDTO, CreditLedgerPageDTO, InvoiceDTO, SeatType, SeatsDTO, SubscriptionDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { BILLING_ROOT, date, money, num, useBillingAccount, useBillingOverview, useInvoices, usePlanCatalogue, useSeats } from '@/lib/billing';
import {
  Button, Card, CardBody, CardHeader, Dialog, DialogContent, EmptyState, ErrorState, Input, Notice, Select, SettingsSection, Skeleton, SkeletonRows,
  StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, buttonVariants, type Tone,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';

const ChangePlanDialog = dynamic(() => import('./ChangePlanDialog'), { ssr: false });

// ───────────────────────── seats ─────────────────────────

function SeatCount({ label, c }: { label: string; c: SeatsDTO['full'] }) {
  const t = useTranslations('billingP11.seats');
  const locale = useLocale();
  const cap = c.purchased ?? c.planMax;
  return (
    <Card className="p-4">
      <p className="text-ui text-fg-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">
        {num(c.used + c.pending, locale)}<span className="text-base font-normal text-fg-subtle"> / {cap == null ? t('unlimited') : num(cap, locale)}</span>
      </p>
      <p className="mt-1 text-xs text-fg-subtle">{c.pending ? t('pending', { n: c.pending }) : t('noPending')}</p>
    </Card>
  );
}

export function SeatsSection() {
  const t = useTranslations('billingP11');
  const locale = useLocale();
  const qc = useQueryClient();
  const seats = useSeats();
  const overview = useBillingOverview();
  const [adding, setAdding] = useState(false);
  const assign = useMutation({
    mutationFn: (a: { userId: string; seatType: SeatType }) => api.put<SeatsDTO>(`/billing/seats/${a.userId}`, { seatType: a.seatType }),
    onSuccess: (d) => { qc.setQueryData(['billing', 'seats'], d); void qc.invalidateQueries({ queryKey: BILLING_ROOT }); toast.success(t('seats.saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const sub = overview.data?.subscription;
  return (
    <SettingsSection title={t('seats.title')} description={t('seats.description')}
      actions={sub && sub.mode !== 'contract' && sub.status === 'active' ? <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>{t('seats.add')}</Button> : undefined}>
      {seats.isLoading && <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-2"><Skeleton className="h-24" /><Skeleton className="h-24" /></div><SkeletonRows rows={5} /></div>}
      {seats.isError && <ErrorState description={errorMessage(seats.error)} onRetry={() => seats.refetch()} />}
      {seats.data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <SeatCount label={t('seats.full')} c={seats.data.full} />
            <SeatCount label={t('seats.viewer')} c={seats.data.viewer} />
          </div>
          <p className="text-xs leading-relaxed text-fg-subtle">{t('seats.help')}</p>
          <TableContainer>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('seats.member')}</TableHead>
                  <TableHead className="hidden sm:table-cell">{t('seats.role')}</TableHead>
                  <TableHead>{t('seats.seat')}</TableHead>
                  <TableHead className="hidden md:table-cell">{t('seats.lastActive')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {seats.data.members.map((m) => {
                  const fixed = m.role === 'owner' || m.role === 'admin' || m.role === 'guest';
                  return (
                    <TableRow key={m.userId}>
                      <TableCell truncate title={m.email} className="max-w-[220px]">
                        <span className="block truncate text-fg">{m.name}</span>
                        <span className="block truncate text-xs text-fg-subtle">{m.email}</span>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">{t(`roles.${m.role}`)}</TableCell>
                      <TableCell>
                        {fixed ? <span className="text-fg-muted">{m.seatType ? t(`seats.type.${m.seatType}`) : t('seats.type.none')}</span> : (
                          <Select aria-label={t('seats.seatFor', { name: m.name })} className="h-8 w-32 text-base sm:text-ui" value={m.seatType ?? 'full'}
                            disabled={assign.isPending} onChange={(e) => assign.mutate({ userId: m.userId, seatType: e.target.value as SeatType })}>
                            <option value="full">{t('seats.type.full')}</option>
                            <option value="viewer">{t('seats.type.viewer')}</option>
                          </Select>
                        )}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-fg-muted">{m.lastActiveAt ? date(m.lastActiveAt, locale) : t('seats.never')}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
      {adding && sub && overview.data && (
        <PlansThenDialog onClose={() => setAdding(false)} subscription={sub} seatsFull={(sub.seatsFull ?? 1) + 1} />
      )}
    </SettingsSection>
  );
}

function PlansThenDialog({ onClose, subscription, seatsFull }: { onClose: () => void; subscription: SubscriptionDTO; seatsFull: number }) {
  const plans = usePlanCatalogue();
  if (!plans.data) return null;
  return <ChangePlanDialog open onOpenChange={(v) => { if (!v) onClose(); }} plans={plans.data.plans} subscription={subscription} initialPlanId={subscription.planId} initialSeatsFull={seatsFull} />;
}

// ───────────────────────── credits ─────────────────────────

const KIND_TONE: Record<string, Tone> = { grant: 'positive', topup: 'positive', usage: 'neutral', expiry: 'neutral', overage: 'caution', adjustment: 'info' };

export function CreditsSection() {
  const t = useTranslations('billingP11');
  const locale = useLocale();
  const qc = useQueryClient();
  const ledger = useInfiniteQuery({
    queryKey: ['billing', 'credits'],
    queryFn: ({ pageParam }) => api.get<CreditLedgerPageDTO>(`/billing/credits?limit=25${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const buy = useMutation({
    mutationFn: () => api.post('/billing/addons', { addonId: 'credits_5k', quantity: 1 }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: BILLING_ROOT }); toast.success(t('credits.bought')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const first = ledger.data?.pages[0];
  const s = first?.summary;
  const items = ledger.data?.pages.flatMap((p) => p.items) ?? [];
  const maxDay = Math.max(1, ...(first?.byDay ?? []).map((d) => d.credits));
  return (
    <SettingsSection title={t('credits.title')} description={t('credits.description')}
      actions={s && !s.unlimited ? <Button size="sm" variant="secondary" loading={buy.isPending} onClick={() => buy.mutate()}>{t('credits.buy')}</Button> : undefined}>
      {ledger.isLoading && <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-3"><Skeleton className="h-20" /><Skeleton className="h-20" /><Skeleton className="h-20" /></div><SkeletonRows rows={6} /></div>}
      {ledger.isError && <ErrorState description={errorMessage(ledger.error)} onRetry={() => ledger.refetch()} />}
      {s && (
        <>
          {s.unlimited
            ? <Notice tone="success" title={t('credits.unlimitedTitle')}>{t('credits.unlimitedBody', { used: num(s.usedThisPeriod, locale, 1) })}</Notice>
            : (
              <div className="grid gap-3 sm:grid-cols-3">
                <Card className="p-4"><p className="text-ui text-fg-muted">{t('credits.balance')}</p><p className={`mt-1 text-2xl font-semibold tabular-nums ${s.balance <= 0 ? 'text-negative' : ''}`}>{num(s.balance, locale)}</p>{s.low && <p className="mt-1 text-xs text-caution">{t('credits.low')}</p>}</Card>
                <Card className="p-4"><p className="text-ui text-fg-muted">{t('credits.used')}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{num(s.usedThisPeriod, locale, 1)}</p><p className="mt-1 text-xs text-fg-subtle">{t('credits.ofAllowance', { n: num(s.allowance ?? 0, locale) })}</p></Card>
                <Card className="p-4"><p className="text-ui text-fg-muted">{t('credits.renews')}</p><p className="mt-1 text-2xl font-semibold">{date(s.periodEnd, locale)}</p><p className="mt-1 text-xs text-fg-subtle">{t('credits.topups', { n: num(s.topups, locale) })}</p></Card>
              </div>
            )}
          <p className="text-xs leading-relaxed text-fg-subtle">{t('credits.explain')}</p>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('credits.byDay')} />
              <CardBody>
                {first!.byDay.length === 0 ? <EmptyState compact icon={<Coins />} title={t('credits.noUsage')} /> : (
                  <ul className="space-y-1.5">
                    {first!.byDay.slice(-14).map((d) => (
                      <li key={d.day} className="grid grid-cols-[80px_1fr_64px] items-center gap-2 text-xs">
                        <span className="text-fg-subtle">{date(`${d.day}T12:00:00Z`, locale)}</span>
                        <span className="h-1.5 overflow-hidden rounded-full bg-surface-sunken"><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(2, (d.credits / maxDay) * 100)}%` }} /></span>
                        <span className="text-right tabular-nums text-fg-muted">{num(d.credits, locale, 1)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardBody>
            </Card>
            <Card>
              <CardHeader title={t('credits.byFeature')} />
              <CardBody>
                {first!.byFeature.length === 0 ? <EmptyState compact icon={<Coins />} title={t('credits.noUsage')} /> : (
                  <ul className="space-y-1.5 text-ui">
                    {first!.byFeature.map((f) => (
                      <li key={f.feature} className="flex justify-between gap-3"><span className="truncate text-fg-muted">{f.feature}</span><span className="tabular-nums">{num(f.credits, locale, 1)}</span></li>
                    ))}
                  </ul>
                )}
              </CardBody>
            </Card>
          </div>
          <h3 className="text-ui font-medium text-fg">{t('credits.ledger')}</h3>
          {items.length === 0 ? <EmptyState icon={<Coins />} title={t('credits.emptyLedger')} description={t('credits.emptyLedgerBody')} /> : (
            <TableContainer>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-28">{t('credits.date')}</TableHead>
                    <TableHead>{t('credits.entry')}</TableHead>
                    <TableHead numeric>{t('credits.amount')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell className="text-fg-muted">{date(i.createdAt, locale)}</TableCell>
                      <TableCell truncate title={i.description} className="max-w-[360px]">
                        <StatusDot tone={KIND_TONE[i.kind] ?? 'neutral'} label={t(`credits.kind.${i.kind}`)} />
                        <span className="ml-2 hidden text-xs text-fg-subtle sm:inline">{i.description}</span>
                      </TableCell>
                      <TableCell numeric className={i.credits < 0 ? 'text-fg-muted' : 'text-positive'}>{i.credits > 0 ? '+' : ''}{num(i.credits, locale, 1)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          {ledger.hasNextPage && <Button variant="secondary" size="sm" className="self-start" loading={ledger.isFetchingNextPage} onClick={() => ledger.fetchNextPage()}>{t('credits.more')}</Button>}
        </>
      )}
    </SettingsSection>
  );
}

// ───────────────────────── invoices ─────────────────────────

const INVOICE_TONE: Record<string, Tone> = { draft: 'neutral', open: 'caution', paid: 'positive', void: 'neutral' };
const paySchema = z.object({ reference: z.string().trim().min(1).max(120) });

function PayDialog({ invoice, stripe, onClose }: { invoice: InvoiceDTO; stripe: boolean; onClose: () => void }) {
  const t = useTranslations('billingP11.invoices');
  const locale = useLocale();
  const qc = useQueryClient();
  const form = useZodForm(paySchema, { defaultValues: { reference: '' } });
  const pay = useMutation({
    mutationFn: (body: { reference?: string; method: 'manual' | 'card' }) => api.post<{ checkoutUrl: string | null }>(`/billing/invoices/${invoice.id}/pay`, body),
    onSuccess: (r) => {
      if (r.checkoutUrl) { window.location.assign(r.checkoutUrl); return; }
      void qc.invalidateQueries({ queryKey: BILLING_ROOT });
      toast.success(t('paid'));
      onClose();
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent title={t('payTitle', { number: invoice.number })} description={t('payDescription', { amount: money(invoice.totalCents, invoice.currency, locale) })}>
        <Form form={form} onSubmit={(v) => pay.mutate({ reference: v.reference, method: 'manual' })} className="flex flex-col gap-4">
          <FormField form={form} name="reference" label={t('reference')} hint={t('referenceHint')} required>
            {(f) => <Input autoComplete="off" maxLength={120} className="text-base sm:text-ui" {...f} />}
          </FormField>
          <FormRootError form={form} />
          <div className="flex flex-wrap justify-end gap-2">
            {stripe && <Button type="button" variant="secondary" loading={pay.isPending && pay.variables?.method === 'card'} onClick={() => pay.mutate({ method: 'card' })}>{t('payCard')}</Button>}
            <SubmitButton form={form} loading={pay.isPending && pay.variables?.method === 'manual'}>{t('record')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export function InvoicesSection() {
  const t = useTranslations('billingP11.invoices');
  const locale = useLocale();
  const invoices = useInvoices();
  const overview = useBillingOverview();
  const [paying, setPaying] = useState<InvoiceDTO | null>(null);
  return (
    <SettingsSection title={t('title')} description={t('description')}>
      {invoices.isLoading && <SkeletonRows rows={5} />}
      {invoices.isError && <ErrorState description={errorMessage(invoices.error)} onRetry={() => invoices.refetch()} />}
      {invoices.data?.length === 0 && <EmptyState icon={<Receipt />} title={t('empty')} description={t('emptyBody')} />}
      {!!invoices.data?.length && (
        <TableContainer>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('number')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('issued')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('due')}</TableHead>
                <TableHead>{t('status')}</TableHead>
                <TableHead numeric>{t('total')}</TableHead>
                <TableHead className="w-[1%]"><span className="sr-only">{t('actions')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.data.map((i) => (
                <TableRow key={i.id}>
                  <TableCell truncate title={i.number} className="max-w-[180px] font-medium">{i.number}</TableCell>
                  <TableCell className="hidden text-fg-muted sm:table-cell">{date(i.issuedAt, locale)}</TableCell>
                  <TableCell className="hidden text-fg-muted md:table-cell">{date(i.dueAt, locale)}</TableCell>
                  <TableCell><StatusDot tone={INVOICE_TONE[i.status] ?? 'neutral'} label={t(`statusLabel.${i.status}`)} /></TableCell>
                  <TableCell numeric>{money(i.totalCents, i.currency, locale)}</TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      {i.status === 'open' && <Button size="sm" variant="secondary" onClick={() => setPaying(i)}>{t('pay')}</Button>}
                      <a href={api.url(`/billing/invoices/${i.id}/download?format=html`)} target="_blank" rel="noreferrer" aria-label={t('view', { number: i.number })}
                        className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}><ExternalLink className="h-3.5 w-3.5" /></a>
                      <a href={api.url(`/billing/invoices/${i.id}/download`)} aria-label={t('download', { number: i.number })}
                        className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}><Download className="h-3.5 w-3.5" /></a>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <p className="text-xs leading-relaxed text-fg-subtle">{t('manualNote')} <Link href="/settings?tab=billing-details" className="text-accent underline-offset-2 hover:underline">{t('detailsLink')}</Link></p>
      {paying && <PayDialog invoice={paying} stripe={!!overview.data?.stripeEnabled} onClose={() => setPaying(null)} />}
    </SettingsSection>
  );
}

// ───────────────────────── billing details ─────────────────────────

const accountSchema = z.object({
  companyName: z.string().trim().min(1).max(200),
  billingEmail: z.string().trim().min(1).max(320).email(),
  addressLine1: z.string().trim().max(200),
  addressLine2: z.string().trim().max(200),
  city: z.string().trim().max(120),
  postalCode: z.string().trim().max(40),
  region: z.string().trim().max(120),
  country: z.string().trim().max(2),
  taxId: z.string().trim().max(60),
  taxRatePct: z.coerce.number().min(0).max(50),
  poNumber: z.string().trim().max(60),
});

export function BillingDetailsSection() {
  const t = useTranslations('billingP11.details');
  const account = useBillingAccount();
  return (
    <SettingsSection title={t('title')} description={t('description')}>
      {account.isLoading && <Card className="p-5"><div className="grid gap-4 sm:grid-cols-2">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div></Card>}
      {account.isError && <ErrorState description={errorMessage(account.error)} onRetry={() => account.refetch()} />}
      {account.data && <DetailsForm account={account.data} />}
    </SettingsSection>
  );
}

function DetailsForm({ account }: { account: BillingAccountDTO }) {
  const t = useTranslations('billingP11.details');
  const qc = useQueryClient();
  const form = useZodForm(accountSchema, {
    defaultValues: {
      companyName: account.companyName, billingEmail: account.billingEmail, addressLine1: account.addressLine1, addressLine2: account.addressLine2,
      city: account.city, postalCode: account.postalCode, region: account.region, country: account.country, taxId: account.taxId,
      taxRatePct: account.taxRatePct, poNumber: account.poNumber,
    },
  });
  const save = useMutation({
    mutationFn: (v: z.output<typeof accountSchema>) => api.put<BillingAccountDTO>('/billing/account', v),
    onSuccess: (d) => { qc.setQueryData(['billing', 'account'], d); form.reset(form.getValues()); toast.success(t('saved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const text = (name: Exclude<keyof z.input<typeof accountSchema>, 'taxRatePct'>, label: string, opts: { required?: boolean; hint?: string; type?: string; auto?: string; max?: number; className?: string } = {}) => (
    <FormField form={form} name={name} label={label} required={opts.required} hint={opts.hint} className={opts.className}>
      {(f) => <Input type={opts.type ?? 'text'} autoComplete={opts.auto} maxLength={opts.max} className="text-base sm:text-ui" {...f} />}
    </FormField>
  );
  return (
    <Card>
      <Form form={form} onSubmit={(v) => save.mutate(v)}>
        <CardBody className="grid gap-4 sm:grid-cols-2">
          {text('companyName', t('company'), { required: true, auto: 'organization', max: 200 })}
          {text('billingEmail', t('email'), { required: true, type: 'email', auto: 'email', hint: t('emailHint') })}
          {text('addressLine1', t('address1'), { auto: 'address-line1', className: 'sm:col-span-2' })}
          {text('addressLine2', t('address2'), { auto: 'address-line2', className: 'sm:col-span-2' })}
          {text('city', t('city'), { auto: 'address-level2' })}
          {text('postalCode', t('postalCode'), { auto: 'postal-code' })}
          {text('region', t('region'), { auto: 'address-level1' })}
          {text('country', t('country'), { auto: 'country', max: 2, hint: t('countryHint') })}
          {text('taxId', t('taxId'), { hint: t('taxIdHint') })}
          <FormField form={form} name="taxRatePct" label={t('taxRate')} hint={t('taxRateHint')}>
            {(f) => <Input type="number" inputMode="decimal" step="0.01" min={0} max={50} className="text-base sm:text-ui" {...f} />}
          </FormField>
          {text('poNumber', t('poNumber'), { max: 60 })}
          <FormRootError form={form} className="sm:col-span-2" />
        </CardBody>
        <div className="flex justify-end border-t border-border bg-surface-raised px-4 py-3">
          <SubmitButton form={form} loading={save.isPending}>{t('save')}</SubmitButton>
        </div>
      </Form>
    </Card>
  );
}
