import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pageMeta } from '@/components/site/meta';
import { Container } from '@/components/site/blocks';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('billingP11.pricing');
  return pageMeta(t('title'), t('subtitle'), '/pricing');
}

/** The pricing page predates the site layout; this wrapper gives it the site's page width and spacing. */
export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return <Container className="pb-4 pt-10 md:pt-14">{children}</Container>;
}
