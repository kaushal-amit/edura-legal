import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Info } from 'lucide-react';
import { Container, PageHero } from '@/components/site/blocks';
import { LEGAL_DOCS, LEGAL_KEY, type LegalDoc } from '@/components/site/products';
import { pageMeta } from '@/components/site/meta';
import { LEGAL_CONTENT, LEGAL_UPDATED } from '@/content/legal';
import { formatDate } from '@/i18n/format';

type Params = { doc: string };
const isDoc = (d: string): d is LegalDoc => (LEGAL_DOCS as readonly string[]).includes(d);

export function generateStaticParams(): Params[] {
  return LEGAL_DOCS.map((doc) => ({ doc }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { doc } = await params;
  if (!isDoc(doc)) return {};
  const t = await getTranslations('site.legal');
  return pageMeta(t(LEGAL_KEY[doc]), t(`${LEGAL_KEY[doc]}Lead`), `/legal/${doc}`);
}

export default async function LegalPage({ params }: { params: Promise<Params> }) {
  const { doc } = await params;
  if (!isDoc(doc)) notFound();
  const t = await getTranslations('site.legal');
  const tc = await getTranslations('site.common');
  const locale = await getLocale();
  const sections = LEGAL_CONTENT[doc]!;
  return (
    <>
      <PageHero title={t(LEGAL_KEY[doc])} lead={t(`${LEGAL_KEY[doc]}Lead`)} />
      <Container className="pt-10">
        <div role="note" className="mb-8 flex max-w-3xl gap-3 rounded-xl border border-caution/40 bg-caution-soft p-4 text-sm text-caution">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div><p className="font-medium">{tc('templateBanner')}</p>{locale !== 'en' && <p className="mt-1">{tc('englishOnly')}</p>}</div>
        </div>
        <div className="grid gap-10 lg:grid-cols-[220px_1fr]">
          <nav aria-label={tc('onThisPage')} className="hidden lg:block">
            <div className="sticky top-24 space-y-1 text-sm">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{tc('onThisPage')}</div>
              {sections.map((s, i) => <a key={s.h} href={`#s${i + 1}`} className="block py-0.5 text-fg-muted hover:text-fg">{s.h}</a>)}
            </div>
          </nav>
          <article lang="en" className="max-w-3xl space-y-8">
            <p className="text-ui text-fg-subtle">{tc('lastUpdated', { date: formatDate(LEGAL_UPDATED, locale) })}</p>
            {sections.map((s, i) => (
              <section key={s.h} id={`s${i + 1}`} className="scroll-mt-24">
                <h2 className="font-display text-xl">{s.h}</h2>
                {s.p.map((p) => <p key={p} className="mt-2 text-base leading-relaxed text-fg-muted">{p}</p>)}
              </section>
            ))}
          </article>
        </div>
      </Container>
    </>
  );
}
