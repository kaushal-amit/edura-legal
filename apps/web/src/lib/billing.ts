'use client';
// Phase 11 — B1: Plan & billing on the web. Server data in TanStack Query; refusals from the API (HTTP 402 with a
// billing code) are broadcast by the API client as an `edura:billing-limit` event and shown by <UpgradePromptHost/>.
import { useQuery } from '@tanstack/react-query';
import {
  isBillingErrorCode, type BillingAccountDTO, type BillingErrorDetails, type BillingOverviewDTO, type BillingStatusDTO,
  type CreditLedgerPageDTO, type InvoiceDTO, type PlanCatalogueDTO, type SeatsDTO,
} from '@edura/shared';
import { api, ApiError } from './api';

export const BILLING_KEYS = {
  status: ['billing', 'status'] as const,
  overview: ['billing', 'overview'] as const,
  plans: ['billing', 'plans'] as const,
  seats: ['billing', 'seats'] as const,
  credits: ['billing', 'credits'] as const,
  invoices: ['billing', 'invoices'] as const,
  account: ['billing', 'account'] as const,
};
export const BILLING_ROOT = ['billing'] as const;

export const BILLING_LIMIT_EVENT = 'edura:billing-limit';
export interface BillingLimitEventDetail { method: string; body: unknown }

/** Parses the event the API client sends for every HTTP 402 (null when it is not a plan refusal). */
export function parseBillingLimit(detail: BillingLimitEventDetail): { message: string; details: BillingErrorDetails; method: string } | null {
  const b = detail.body as { message?: unknown; details?: { code?: unknown } } | null;
  if (!b || !isBillingErrorCode(b.details?.code)) return null;
  return { message: typeof b.message === 'string' ? b.message : '', details: b.details as BillingErrorDetails, method: detail.method };
}

/** The billing details of an ApiError, when it is a plan refusal. */
export function billingErrorOf(e: unknown): BillingErrorDetails | null {
  if (!(e instanceof ApiError) || e.status !== 402) return null;
  const d = (e.details as { details?: { code?: unknown } } | undefined)?.details;
  return d && isBillingErrorCode(d.code) ? (d as BillingErrorDetails) : null;
}

export function useBillingStatus(enabled = true) {
  return useQuery<BillingStatusDTO, ApiError>({
    queryKey: BILLING_KEYS.status, queryFn: () => api.get<BillingStatusDTO>('/billing/status'), staleTime: 60_000, retry: false, enabled,
  });
}
export const useBillingOverview = () => useQuery<BillingOverviewDTO, ApiError>({ queryKey: BILLING_KEYS.overview, queryFn: () => api.get('/billing/overview') });
export const usePlanCatalogue = () => useQuery<PlanCatalogueDTO, ApiError>({ queryKey: BILLING_KEYS.plans, queryFn: () => api.get('/billing/plans'), staleTime: 10 * 60_000 });
export const useSeats = () => useQuery<SeatsDTO, ApiError>({ queryKey: BILLING_KEYS.seats, queryFn: () => api.get('/billing/seats') });
export const useInvoices = () => useQuery<InvoiceDTO[], ApiError>({ queryKey: BILLING_KEYS.invoices, queryFn: () => api.get('/billing/invoices') });
export const useBillingAccount = () => useQuery<BillingAccountDTO, ApiError>({ queryKey: BILLING_KEYS.account, queryFn: () => api.get('/billing/account') });
export type { CreditLedgerPageDTO };

/** "€1,234.00" in the UI language. */
export function money(cents: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);
}
export function num(n: number, locale: string, digits = 0): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);
}
export function date(iso: string | null, locale: string): string {
  return iso ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso)) : '—';
}
