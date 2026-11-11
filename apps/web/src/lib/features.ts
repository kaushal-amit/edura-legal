'use client';
// Phase 7 — G1: workspace feature controls on the web side.
//   const on = useFeature('translate');   // false hides the entry point
//   <FeatureGate feature="translate">…</FeatureGate>   (components/FeatureGate.tsx)
// Flags come from GET /api/features (the caller's effective flags). While loading, or when the request fails (for
// example for a guest), the feature's default applies. The API enforces the same switch with assertFeature().
import { useQuery } from '@tanstack/react-query';
import { FEATURE_DEFINITIONS, type FeatureFlagsDTO, type FeatureKey } from '@edura/shared';
import { api, ApiError } from './api';

export const FEATURES_QUERY_KEY = ['features'] as const;

export function useFeatureFlags() {
  return useQuery<FeatureFlagsDTO, ApiError>({
    queryKey: FEATURES_QUERY_KEY,
    queryFn: () => api.get<FeatureFlagsDTO>('/features'),
    staleTime: 60_000,
    retry: false,
  });
}

export function useFeature(key: FeatureKey): boolean {
  const q = useFeatureFlags();
  return q.data?.flags[key] ?? FEATURE_DEFINITIONS[key].defaultEnabled;
}

/** Like useFeature, plus whether the answer is still the default because the flags have not loaded. */
export function useFeatureState(key: FeatureKey): { enabled: boolean; loading: boolean } {
  const q = useFeatureFlags();
  return { enabled: q.data?.flags[key] ?? FEATURE_DEFINITIONS[key].defaultEnabled, loading: q.isLoading };
}

