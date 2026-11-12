import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Card, Container, PageHero, Section } from '@/components/site/blocks';
import { btn } from '@/components/site/cta';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.developers');
  return pageMeta(t('title'), t('metaDescription'), '/developers');
}

const code = 'rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[0.9em] text-fg';

export default async function DevelopersPage() {
  const t = await getTranslations('site.developers');
  const tools: [string, string][] = [
    ['ask', 'toolAsk'], ['ask_source', 'toolAskSource'], ['list_sources', 'toolListSources'], ['list_vaults', 'toolListVaults'], ['ask_vault', 'toolAskVault'],
  ];
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')}>
        <a href="/api/v1/docs" className={btn('primary', 'lg')}>{t('reference')}</a>
        <a href="/api/v1/openapi.json" className={btn('secondary', 'lg')}>{t('openapi')}</a>
      </PageHero>
      <Section>
        <div className="grid gap-4 md:grid-cols-2">
          <Card title={t('apiTitle')}>{t('apiBody')}</Card>
          <Card title={t('keysTitle')}>{t('keysBody')}</Card>
          <Card title={t('webhooksTitle')}>{t('webhooksBody')}</Card>
          <Card title={t('sdkTitle')}>
            <p>{t('sdkBody')}</p>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-surface-sunken p-3 font-mono text-xs text-fg"><code>pnpm add @edura/sdk</code></pre>
          </Card>
        </div>
      </Section>
      <Section title={t('mcpTitle')} lead={t('mcpBody')}>
        <div className="grid gap-8 lg:grid-cols-2">
          <ol className="list-decimal space-y-3 pl-5 text-base text-fg-muted marker:font-semibold marker:text-accent">
            {(['mcpS1', 'mcpS2', 'mcpS3', 'mcpS4'] as const).map((k) => <li key={k}>{t(k)}</li>)}
          </ol>
          <div className="space-y-5">
            <div>
              <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t('mcpUrl')}</div>
              <pre className="overflow-x-auto rounded-lg border border-border bg-surface-sunken p-3 font-mono text-sm"><code>https://your-edura-host/api/mcp</code></pre>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t('mcpTools')}</div>
              <ul className="space-y-2 text-sm text-fg-muted">
                {tools.map(([n, k]) => <li key={n}><code className={code}>{n}</code> {t(k as 'toolAsk')}</li>)}
              </ul>
            </div>
          </div>
        </div>
      </Section>
      <Container className="pt-12">
        <p className="text-sm text-fg-muted">{t('pricingNote')} <Link href="/pricing" className="text-accent underline underline-offset-2">/pricing</Link></p>
      </Container>
    </>
  );
}
