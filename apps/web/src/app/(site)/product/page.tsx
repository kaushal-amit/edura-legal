import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHero, Section } from '@/components/site/blocks';
import { PRODUCT_ICON, PRODUCT_SLUGS, productHref } from '@/components/site/products';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.product');
  return pageMeta(t('title'), t('lead'), '/product');
}

export default async function ProductIndex() {
  const t = await getTranslations('site.product');
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')} />
      <Section>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PRODUCT_SLUGS.map((s) => {
            const Icon = PRODUCT_ICON[s];
            return (
              <Link key={s} href={productHref(s)} className="rounded-xl border border-border bg-surface p-6 shadow-sm transition-colors hover:bg-surface-raised">
                <Icon className="mb-3 h-5 w-5 text-accent" aria-hidden />
                <h2 className="text-base font-semibold">{t(`${s}.nav`)}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-fg-muted">{t(`${s}.tag`)}</p>
              </Link>
            );
          })}
        </div>
      </Section>
    </>
  );
}
