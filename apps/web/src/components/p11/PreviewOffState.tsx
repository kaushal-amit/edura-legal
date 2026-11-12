'use client';
// Phase 11 — B3: shown where a preview feature is used while it is off for the caller.
import Link from 'next/link';
import { FlaskConical } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FEATURE_DEFINITIONS, type FeatureKey } from '@edura/shared';
import { EmptyState, buttonVariants } from '@/components/ui';
import { isAdminRole, useMe } from '@/lib/hooks';

export function PreviewOffState({ feature }: { feature: FeatureKey }) {
  const t = useTranslations('p11.preview');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  return (
    <EmptyState
      icon={<FlaskConical />}
      title={t('offTitle', { feature: t.has(`featureNames.${feature}`) ? t(`featureNames.${feature}`) : FEATURE_DEFINITIONS[feature].label })}
      description={admin ? t('offAdmin') : t('offMember')}
      action={admin ? <Link href="/settings?tab=features" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>{t('openFeatures')}</Link> : undefined}
    />
  );
}
