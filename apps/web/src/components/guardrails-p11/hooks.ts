'use client';
// Phase 11 — B5: queries for guardrails, simulations and regions.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  GuardrailPolicyDTO, RegionDirectoryDTO, RunGuardrailSummaryDTO, RunGuardrailsDTO, SimulationRunDTO, TestSetDTO, WorkspaceRegionDTO,
} from '@edura/shared';
import { api } from '@/lib/api';

/** A custom agent or a workflow; null = the workspace defaults. */
export type GuardrailTarget = { kind: 'agents' | 'workflows'; id: string } | null;

export const guardrailPath = (t: GuardrailTarget) => (t ? `/guardrails/${t.kind}/${t.id}` : '/guardrails/defaults');

export const qualityKeys = {
  policy: (t: GuardrailTarget) => ['guardrails', 'policy', t?.kind ?? 'workspace', t?.id ?? ''] as const,
  run: (runId: string) => ['guardrails', 'run', runId] as const,
  summaries: (ids: string[]) => ['guardrails', 'summaries', ids.join(',')] as const,
  testSets: (kind: string, id: string) => ['simulations', 'sets', kind, id] as const,
  simRuns: (setId: string) => ['simulations', 'runs', setId] as const,
  sim: (simId: string) => ['simulations', 'run', simId] as const,
  regionDirectory: ['regions', 'directory'] as const,
  workspaceRegion: ['regions', 'workspace'] as const,
};

export function useGuardrailPolicy(target: GuardrailTarget) {
  return useQuery({ queryKey: qualityKeys.policy(target), queryFn: () => api.get<GuardrailPolicyDTO>(guardrailPath(target)) });
}

export function useRunGuardrails(runId: string, live: boolean) {
  return useQuery({
    queryKey: qualityKeys.run(runId),
    queryFn: () => api.get<RunGuardrailsDTO>(`/guardrails/runs/${runId}`),
    refetchInterval: live ? 5000 : false,
  });
}

export function useRunGuardrailSummaries(ids: string[]) {
  return useQuery({
    queryKey: qualityKeys.summaries(ids),
    queryFn: () => api.get<RunGuardrailSummaryDTO[]>(`/guardrails/run-summaries?ids=${ids.join(',')}`),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

export function useTestSets(kind: 'agents' | 'workflows', id: string) {
  return useQuery({ queryKey: qualityKeys.testSets(kind, id), queryFn: () => api.get<TestSetDTO[]>(`/simulations/${kind}/${id}/test-sets`) });
}

export function useSimulationRuns(setId: string | null) {
  return useQuery({
    queryKey: qualityKeys.simRuns(setId ?? ''),
    queryFn: () => api.get<SimulationRunDTO[]>(`/simulations/test-sets/${setId}/runs`),
    enabled: !!setId,
    placeholderData: keepPreviousData,
  });
}

export function useSimulation(simId: string | null) {
  return useQuery({
    queryKey: qualityKeys.sim(simId ?? ''),
    queryFn: () => api.get<SimulationRunDTO>(`/simulations/runs/${simId}`),
    enabled: !!simId,
    refetchInterval: (q) => (q.state.data && (q.state.data.status === 'queued' || q.state.data.status === 'running') ? 3000 : false),
  });
}

export function useRegionDirectory() {
  return useQuery({ queryKey: qualityKeys.regionDirectory, queryFn: () => api.get<RegionDirectoryDTO>('/regions/directory'), staleTime: 10 * 60_000 });
}

export function useWorkspaceRegion() {
  return useQuery({ queryKey: qualityKeys.workspaceRegion, queryFn: () => api.get<WorkspaceRegionDTO>('/regions/workspace'), staleTime: 10 * 60_000 });
}
