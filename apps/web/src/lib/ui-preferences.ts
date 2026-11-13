'use client';
// Phase 13 — A1: per-person UI preferences kept on the server (GET/PUT /api/ui-preferences), so they follow the person
// across browsers. Today: the navigation mode (Essentials for people in their first two weeks, until they choose).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NavMode, UiPreferencesDTO } from '@edura/shared';
import { api } from './api';
import { useMe } from './hooks';

const key = ['ui-preferences'] as const;

export function useNavMode(): { mode: NavMode; setMode: (m: NavMode) => void; ready: boolean } {
  const me = useMe();
  const qc = useQueryClient();
  const enabled = !!me.data && me.data.role !== 'guest';
  const q = useQuery({ queryKey: key, queryFn: () => api.get<UiPreferencesDTO>('/ui-preferences'), enabled, staleTime: 10 * 60_000 });
  const m = useMutation({
    mutationFn: (navMode: NavMode) => api.put<UiPreferencesDTO>('/ui-preferences', { navMode }),
    onMutate: async (navMode) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<UiPreferencesDTO>(key);
      qc.setQueryData<UiPreferencesDTO>(key, { navMode, chosen: true });
      return { prev };
    },
    onError: (_e, _v, ctx) => qc.setQueryData(key, ctx?.prev),
    onSuccess: (d) => qc.setQueryData(key, d),
  });
  // Until the preference is known the full navigation shows (nothing disappears after a first paint).
  return { mode: enabled ? q.data?.navMode ?? 'full' : 'full', setMode: (v) => m.mutate(v), ready: !enabled || q.isSuccess };
}
