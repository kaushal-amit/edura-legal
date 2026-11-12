'use client';
// Phase 11 — B3: the "Preview" badge shown wherever a preview-stage feature appears (nav, settings, feature lists).
import { FlaskConical } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { featureStage, type FeatureKey } from '@edura/shared';
import { Badge, Tooltip } from '@/components/ui';
import { cn } from '@/lib/utils';

export function PreviewBadge({ className, compact }: { className?: string; compact?: boolean }) {
  const t = useTranslations('p11.preview');
  return (
    <Tooltip content={t('badgeHint')}>
      <span className={cn('inline-flex shrink-0', className)}>
        <Badge tone="info" aria-label={t('badge')}>
          <FlaskConical aria-hidden />
          {!compact && t('badge')}
        </Badge>
      </span>
    </Tooltip>
  );
}

/** Renders the badge only when the feature is in preview. */
export function FeaturePreviewBadge({ feature, className, compact }: { feature: FeatureKey; className?: string; compact?: boolean }) {
  if (featureStage(feature) !== 'preview') return null;
  return <PreviewBadge className={className} compact={compact} />;
}
