'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { SpaceActivityDTO, SpaceDTO, SpaceDetailDTO, SpaceResourceType } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

export interface ShareableResource { resourceType: SpaceResourceType; resourceId: string; title: string; alreadyShared: boolean }

export const useSpaces = () => useQuery({ queryKey: ['spaces'], queryFn: () => api.get<SpaceDTO[]>('/spaces') });
export const useSpace = (id: string) =>
  useQuery({ queryKey: ['space', id], queryFn: () => api.get<SpaceDetailDTO>(`/spaces/${id}`), retry: false });
export const useSpaceActivity = (id: string, enabled = true) =>
  useQuery({ queryKey: ['space', id, 'activity'], queryFn: () => api.get<SpaceActivityDTO[]>(`/spaces/${id}/activity`), enabled });
export const useShareable = (id: string, enabled: boolean) =>
  useQuery({ queryKey: ['space', id, 'shareable'], queryFn: () => api.get<ShareableResource[]>(`/spaces/${id}/shareable`), enabled });

/** Mutation on a space that returns the refreshed SpaceDetailDTO (writes it straight into the cache). */
export function useSpaceAction<V>(spaceId: string, fn: (v: V) => Promise<SpaceDetailDTO | null>, success?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data) => {
      if (data) qc.setQueryData(['space', spaceId], data);
      qc.invalidateQueries({ queryKey: ['space', spaceId] });
      qc.invalidateQueries({ queryKey: ['spaces'] });
      if (success) toast.success(success);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export const RESOURCE_LABELS: Record<SpaceResourceType, string> = {
  project: 'Project', thread: 'Thread', grid: 'Review grid', matter: 'Matter', contract: 'Contract',
  // Phase 8 — P
  document: 'Document', custom_agent: 'Custom agent', playbook: 'Playbook', workflow: 'Workflow',
};
