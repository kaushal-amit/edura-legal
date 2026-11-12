import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TriangleAlert } from 'lucide-react';
import { PageHero, Section } from '@/components/site/blocks';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.subprocessors');
  return pageMeta(t('title'), t('lead'), '/security/subprocessors');
}

export default async function SubprocessorsPage() {
  const t = await getTranslations('site.subprocessors');
  const rows = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'] as const;
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')} />
      <Section>
        <div role="note" className="mb-6 flex gap-3 rounded-xl border border-caution/40 bg-caution-soft p-4 text-sm text-caution">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><p>{t('notice')}</p>
        </div>
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="border-b border-border bg-surface-sunken text-xs uppercase tracking-wide text-fg-subtle">
              <tr><th scope="col" className="px-4 py-3">{t('name')}</th><th scope="col" className="px-4 py-3">{t('purpose')}</th><th scope="col" className="px-4 py-3">{t('location')}</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r} className="border-b border-border last:border-0">
                  <td className="px-4 py-3 text-fg-subtle">{t('toComplete')}</td>
                  <td className="px-4 py-3">{t(r)}</td>
                  <td className="px-4 py-3 text-fg-subtle">{t('toComplete')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 text-ui text-fg-subtle">{t('lastUpdated')}</p>
        <p className="mt-1 text-ui text-fg-subtle">{t('change')}</p>
      </Section>
    </>
  );
}
