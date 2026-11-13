'use client';
// Phase 13 — A1: guided activation (setup checklist, starter packs, workflow pins). Server state only (TanStack Query).
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  ActivationOrgType, ActivationProfile, ActivationStateDTO, SampleRemovalResultDTO, StarterPackId, StarterPackResultDTO, WorkflowPinDTO,
} from '@edura/shared';
import { api } from './api';
import { errorMessage, useMe } from './hooks';

export const activationQuery = () =>
  queryOptions({ queryKey: ['activation'], queryFn: () => api.get<ActivationStateDTO>('/activation'), staleTime: 60_000 });
export const workflowPinsQuery = () =>
  queryOptions({ queryKey: ['workflow-pins'], queryFn: () => api.get<WorkflowPinDTO[]>('/workflow-pins') });

/** The checklist for the signed-in person (owners/admins: the workspace one; members: their own). */
export function useActivation() {
  const me = useMe();
  const role = me.data?.role;
  const q = useQuery({
    ...activationQuery(),
    enabled: !!role && role !== 'guest' && role !== 'viewer',
    // While the sample documents are being read, check again so "Ask about the samples" turns on by itself.
    refetchInterval: (query) => {
      const s = query.state.data?.samples;
      return s && s.filesTotal > 0 && s.filesReady < s.filesTotal ? 4000 : false;
    },
  });
  return q;
}

/** Everything a starter pack touches, so lists show (or drop) the sample content straight away. */
function refreshSampleViews(qc: QueryClient) {
  for (const key of ['activation', 'projects', 'contracts', 'matters', 'chronologies', 'workflow-pins', 'intake', 'playbooks', 'grids-home']) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

export function useLoadStarterPack(messages: { loaded: string; already: string }) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pack: StarterPackId) => api.post<StarterPackResultDTO>(`/activation/starter-packs/${pack}`),
    onSuccess: (res) => {
      qc.setQueryData(activationQuery().queryKey, res.state);
      toast.success(res.created ? messages.loaded : messages.already);
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: () => refreshSampleViews(qc),
  });
}

export function useRemoveSamples(message: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<SampleRemovalResultDTO>('/activation/samples'),
    onSuccess: (res) => {
      qc.setQueryData(activationQuery().queryKey, res.state);
      toast.success(message);
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: () => refreshSampleViews(qc),
  });
}

/** Optimistic: the checklist (and the pill) hide at once; rolled back if the request fails. */
export function useDismissActivation() {
  const qc = useQueryClient();
  const key = activationQuery().queryKey;
  return useMutation({
    mutationFn: (dismissed: boolean) => api.post<ActivationStateDTO>('/activation/dismiss', { dismissed }),
    onMutate: async (dismissed) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<ActivationStateDTO>(key);
      if (prev) qc.setQueryData(key, { ...prev, dismissedAt: dismissed ? new Date().toISOString() : null, visible: !dismissed && prev.done < prev.total });
      return { prev };
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(key, ctx.prev); toast.error(errorMessage(e)); },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
}

export function useActivationProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (profile: ActivationProfile) => api.put<ActivationStateDTO>('/activation/profile', { profile }),
    onSuccess: (state) => qc.setQueryData(activationQuery().queryKey, state),
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/** Pin or unpin a workflow for the workspace (optimistic). */
export function useToggleWorkflowPin() {
  const qc = useQueryClient();
  const key = workflowPinsQuery().queryKey;
  return useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      pinned ? api.put<WorkflowPinDTO[]>(`/workflow-pins/${id}`, {}) : api.del<WorkflowPinDTO[]>(`/workflow-pins/${id}`),
    onMutate: async ({ id, pinned }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<WorkflowPinDTO[]>(key);
      const list = prev ?? [];
      qc.setQueryData<WorkflowPinDTO[]>(key, pinned
        ? [...list.filter((p) => p.workflowId !== id), { workflowId: id, pinnedAt: new Date().toISOString(), sample: false }]
        : list.filter((p) => p.workflowId !== id));
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast.error(errorMessage(e)); },
    onSuccess: (pins) => qc.setQueryData(key, pins),
  });
}

/** First-run question: what kind of team the workspace is for. */
export function useActivationOrgType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orgType: ActivationOrgType) => api.post<ActivationStateDTO>('/activation/org-type', { orgType }),
    onSuccess: (state) => qc.setQueryData(activationQuery().queryKey, state),
    onError: (e) => toast.error(errorMessage(e)),
  });
}
