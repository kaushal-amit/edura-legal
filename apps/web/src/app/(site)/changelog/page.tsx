import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Container, PageHero } from '@/components/site/blocks';
import { pageMeta } from '@/components/site/meta';
import { formatDate } from '@/i18n/format';
import entries from '@/content/changelog.json';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.changelog');
  return pageMeta(t('title'), t('metaDescription'), '/changelog');
}

export default async function ChangelogPage() {
  const t = await getTranslations('site.changelog');
  const locale = await getLocale();
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')} />
      <Container className="pt-12">
        {locale !== 'en' && <p className="mb-8 text-ui text-fg-subtle">{t('englishOnly')}</p>}
        <ol className="space-y-12 border-l border-border pl-6 sm:pl-10">
          {entries.map((e) => (
            <li key={e.phase} lang="en" className="relative">
              <span aria-hidden className="absolute -left-[31px] top-2 h-2.5 w-2.5 rounded-full bg-accent ring-4 ring-bg sm:-left-[47px]" />
              <div className="flex flex-wrap items-baseline gap-x-3 text-ui text-fg-subtle">
                <span className="font-semibold uppercase tracking-wide text-accent">{t('phase', { n: e.phase })}</span>
                <time dateTime={e.date}>{formatDate(e.date, locale)}</time>
              </div>
              <h2 className="mt-1 font-display text-2xl">{e.title}</h2>
              <ul className="mt-3 max-w-2xl list-disc space-y-1.5 pl-5 text-base text-fg-muted marker:text-fg-subtle">
                {e.items.map((i) => <li key={i}>{i}</li>)}
              </ul>
            </li>
          ))}
        </ol>
      </Container>
    </>
  );
}
