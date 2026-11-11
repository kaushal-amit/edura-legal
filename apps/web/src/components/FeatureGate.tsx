'use client';
import type { ReactNode } from 'react';
import type { FeatureKey } from '@edura/shared';
import { useFeature } from '@/lib/features';

/** Renders its children only when the feature is on for the current user (Phase 7 — G1). */
export function FeatureGate({ feature, children, fallback = null }: { feature: FeatureKey; children: ReactNode; fallback?: ReactNode }) {
  return <>{useFeature(feature) ? children : fallback}</>;
}
