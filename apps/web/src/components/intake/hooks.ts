'use client';
import { useEffect } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  IntakeMemberDTO, IntakePortalDTO, IntakeRuleDTO, IntakeTypeDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { intakeRequestsQuery, type IntakeRequestFilters } from '@/lib/route-queries';

export type RequestFilters = IntakeRequestFilters;

export function useIntakeRequests(f: RequestFilters) {
  return useQuery({
    ...intakeRequestsQuery(f),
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
