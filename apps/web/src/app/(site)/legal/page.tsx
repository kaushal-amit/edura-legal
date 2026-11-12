import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHero, Section } from '@/components/site/blocks';
import { LEGAL_DOCS, LEGAL_KEY } from '@/components/site/products';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.legal');
  return pageMeta(t('title'), t('lead'), '/legal');
}

export default async function LegalIndex() {
  const t = await getTranslations('site.legal');
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')} />
      <Section>
        <div className="grid gap-4 md:grid-cols-2">
          {LEGAL_DOCS.map((d) => (
            <Link key={d} href={`/legal/${d}`} className="rounded-xl border border-border bg-surface p-5 hover:bg-surface-raised">
              <h2 className="text-base font-semibold">{t(LEGAL_KEY[d])}</h2>
              <p className="mt-1 text-sm text-fg-muted">{t(`${LEGAL_KEY[d]}Lead`)}</p>
            </Link>
          ))}
        </div>
      </Section>
    </>
  );
}
