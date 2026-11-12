import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Container, PageHero } from '@/components/site/blocks';
import { StatusBoard } from '@/components/site/StatusBoard';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.status');
  return pageMeta(t('title'), t('metaDescription'), '/status');
}

export default async function StatusPage() {
  const t = await getTranslations('site.status');
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')} />
      <Container className="pt-10"><StatusBoard /></Container>
    </>
  );
}
