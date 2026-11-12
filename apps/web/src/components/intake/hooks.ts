'use client';
import { useEffect } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  IntakeMemberDTO, IntakePortalDTO, IntakeRequestSummaryDTO, IntakeRuleDTO, IntakeTypeDTO,
} from '@edura/shared';
import { api } from '@/lib/api';

export interface RequestFilters {
  view?: 'triage' | 'mine' | 'all' | 'resolved';
  status?: string;
  assignee?: string;
  priority?: string;
  typeId?: string;
  q?: string;
}

function qs(f: RequestFilters): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function useIntakeRequests(f: RequestFilters) {
  return useQuery({
    queryKey: ['intake', 'requests', f],
    queryFn: () => api.get<IntakeRequestSummaryDTO[]>(`/intake/requests${qs(f)}`),
    refetchInterval: 30_000,
    // Changing a filter or the search keeps the old rows on screen until the new ones arrive.
    placeholderData: keepPreviousData,
  });
}

export function useIntakeTypes(enabled = true) {
  return useQuery({
    queryKey: ['intake', 'types'],
    queryFn: () => api.get<IntakeTypeDTO[]>('/intake/types'),
    enabled,
  });
}

export function useIntakeMembers(enabled = true) {
  return useQuery({
    queryKey: ['intake', 'assignees'],
    queryFn: () => api.get<IntakeMemberDTO[]>('/intake/assignees'),
    enabled,
    staleTime: 60_000,
  });
}

export function useIntakePortal(enabled = true) {
  return useQuery({
    queryKey: ['intake', 'portal'],
    queryFn: () => api.get<IntakePortalDTO>('/intake/portal'),
    enabled,
  });
}

export function useIntakeRules(enabled = true) {
  return useQuery({
    queryKey: ['intake', 'rules'],
    queryFn: () => api.get<IntakeRuleDTO[]>('/intake/rules'),
    enabled,
  });
}

/** Live queue updates over SSE; any change invalidates the intake queries. Polling continues as a fallback. */
export function useIntakeLiveUpdates(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/intake/events', { withCredentials: true });
    es.onmessage = () => { void qc.invalidateQueries({ queryKey: ['intake'] }); };
    return () => es.close();
  }, [enabled, qc]);
}
