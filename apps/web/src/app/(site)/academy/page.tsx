import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Container, PageHero } from '@/components/site/blocks';
import { AcademyLessons } from '@/components/site/AcademyLessons';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.academy');
  return pageMeta(t('title'), t('metaDescription'), '/academy');
}

export default async function AcademyPage() {
  const t = await getTranslations('site.academy');
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')} />
      <Container className="pt-10"><AcademyLessons /></Container>
    </>
  );
}
