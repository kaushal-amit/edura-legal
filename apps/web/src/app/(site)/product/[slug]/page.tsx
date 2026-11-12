import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Card, Checklist, CtaBand, PageHero, Section } from '@/components/site/blocks';
import { btn } from '@/components/site/cta';
import { PRODUCT_ICON, PRODUCT_ROUTE, PRODUCT_SLUGS, ROUTE_TO_SLUG, productHref } from '@/components/site/products';
import { pageMeta } from '@/components/site/meta';

type Params = { slug: string };

export function generateStaticParams(): Params[] {
  return PRODUCT_SLUGS.map((s) => ({ slug: PRODUCT_ROUTE[s] }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const key = ROUTE_TO_SLUG[slug];
  if (!key) return {};
  const t = await getTranslations(`site.product.${key}`);
  return pageMeta(t('title'), t('lead'), `/product/${slug}`);
}

export default async function ProductPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const key = ROUTE_TO_SLUG[slug];
  if (!key) notFound();
  const t = await getTranslations(`site.product.${key}`);
  const tp = await getTranslations('site.product');
  const tc = await getTranslations('site.common');
  const th = await getTranslations('site.home');
  const tn = await getTranslations('site.nav');
  const Icon = PRODUCT_ICON[key];
  const related = PRODUCT_SLUGS.filter((s) => s !== key).slice(0, 3);
  return (
    <>
      <PageHero eyebrow={t('nav')} title={t('title')} lead={t('lead')}>
        <Link href="/signup" className={btn('primary', 'lg')}>{tn('getStarted')}</Link>
        <Link href="/pricing" className={btn('secondary', 'lg')}>{tc('viewPricing')}</Link>
      </PageHero>
      <Section>
        <div className="grid gap-4 md:grid-cols-3">
          {(['f1', 'f2', 'f3'] as const).map((f) => (
            <Card key={f} title={t(`${f}t`)} icon={<Icon className="h-5 w-5" aria-hidden />}>{t(`${f}b`)}</Card>
          ))}
        </div>
      </Section>
      <Section>
        <div className="rounded-xl border border-border bg-surface-raised p-6 sm:p-8">
          <Checklist items={[t('p1'), t('p2'), t('p3')]} />
        </div>
      </Section>
      <Section title={tc('related')}>
        <div className="grid gap-4 md:grid-cols-3">
          {related.map((s) => (
            <Link key={s} href={productHref(s)} className="rounded-xl border border-border bg-surface p-5 hover:bg-surface-raised">
              <div className="text-sm font-semibold">{tp(`${s}.nav`)}</div>
              <p className="mt-1 text-sm text-fg-muted">{tp(`${s}.tag`)}</p>
            </Link>
          ))}
        </div>
      </Section>
      <CtaBand title={th('finalTitle')} lead={th('finalLead')} />
    </>
  );
}
