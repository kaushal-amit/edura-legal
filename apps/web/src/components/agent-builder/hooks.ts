'use client';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  CustomAgentDTO, CustomAgentLevel, CustomAgentOversightDTO, CustomAgentRunSummaryDTO, CustomAgentShareDTO,
  CustomAgentSummaryDTO, CustomAgentVersionDTO, PlaybookDTO,
} from '@edura/shared';
import { api } from '@/lib/api';

export const agentKeys = {
  all: ['agent-builder'] as const,
  list: (scope: string, archived = false) => ['agent-builder', 'list', scope, archived] as const,
  one: (id: string) => ['agent-builder', 'agent', id] as const,
  versions: (id: string) => ['agent-builder', 'versions', id] as const,
  shares: (id: string) => ['agent-builder', 'shares', id] as const,
  runs: (id: string) => ['agent-builder', 'runs', id] as const,
  approvals: ['agent-builder', 'approvals'] as const,
};

export function useAgents(scope: 'visible' | 'runnable' | 'all' = 'visible', archived = false, enabled = true) {
  return useQuery({
    queryKey: agentKeys.list(scope, archived),
    queryFn: () => api.get<CustomAgentSummaryDTO[]>(`/agent-builder/agents?scope=${scope}${archived ? '&archived=1' : ''}`),
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}

export function useAgent(id: string | null) {
  return useQuery({ queryKey: agentKeys.one(id ?? ''), queryFn: () => api.get<CustomAgentDTO>(`/agent-builder/agents/${id}`), enabled: !!id });
}

export function useAgentVersions(id: string, enabled = true) {
  return useQuery({ queryKey: agentKeys.versions(id), queryFn: () => api.get<CustomAgentVersionDTO[]>(`/agent-builder/agents/${id}/versions`), enabled });
}

export function useAgentShares(id: string, enabled = true) {
  return useQuery({ queryKey: agentKeys.shares(id), queryFn: () => api.get<CustomAgentShareDTO[]>(`/agent-builder/agents/${id}/shares`), enabled });
}

export function useAgentRuns(id: string, enabled = true) {
  return useQuery({
    queryKey: agentKeys.runs(id),
    queryFn: () => api.get<CustomAgentRunSummaryDTO[]>(`/agent-builder/agents/${id}/runs`),
    enabled,
    refetchInterval: (q) => (q.state.data?.some((r) => ['planning', 'running'].includes(r.status)) ? 5000 : false),
  });
}

export function useApprovals(enabled = true) {
  return useQuery({ queryKey: agentKeys.approvals, queryFn: () => api.get<CustomAgentOversightDTO[]>('/agent-builder/approvals'), enabled });
}

export function usePlaybooks(enabled = true) {
  return useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks'), enabled, staleTime: 60_000 });
}

export const LEVEL_LABEL: Record<CustomAgentLevel, string> = {
  owner: 'Owner', full: 'Full access', edit: 'Can edit', view: 'Can view', run: 'Can run',
};
export const LEVEL_HINT: Record<Exclude<CustomAgentLevel, 'owner'>, string> = {
  run: 'Use the agent; its instructions stay hidden',
  view: 'Run it and see how it is built',
  edit: 'Change it (each save is a new version)',
  full: 'Edit, share, publish and archive',
};

export const VISIBILITY_LABEL = { private: 'Private', shared: 'Shared', published: 'Published' } as const;
export const PUBLISH_LABEL = { draft: 'Not published', pending: 'Awaiting approval', approved: 'Approved', rejected: 'Not approved' } as const;
