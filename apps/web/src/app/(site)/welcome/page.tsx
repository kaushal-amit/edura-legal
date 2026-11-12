import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ArrowRight, Check, Quote } from 'lucide-react';
import { Card, Container, CtaBand, Section } from '@/components/site/blocks';
import { btn } from '@/components/site/cta';
import { PRODUCT_ICON, PRODUCT_SLUGS, productHref } from '@/components/site/products';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.home');
  return pageMeta(t('eyebrow'), t('lead'), '/welcome');
}

/** Decorative product illustration built from markup: no image request, no layout shift. */
function HeroArt() {
  return (
    <div aria-hidden className="relative mx-auto w-full max-w-[460px] select-none">
      <div className="rounded-2xl border border-border bg-surface p-5 shadow-lg">
        <div className="mb-4 h-3 w-2/3 rounded bg-surface-3" />
        <div className="space-y-2.5">
          <div className="h-2.5 w-full rounded bg-surface-2" />
          <div className="h-2.5 w-[92%] rounded bg-surface-2" />
          <div className="flex items-center gap-2">
            <div className="h-2.5 w-[55%] rounded bg-surface-2" />
            <span className="rounded bg-accent-soft px-1.5 text-2xs font-semibold text-accent">1</span>
            <div className="h-2.5 w-[20%] rounded bg-surface-2" />
          </div>
          <div className="h-2.5 w-[78%] rounded bg-surface-2" />
        </div>
        <div className="mt-5 rounded-lg border border-border bg-highlight/30 p-3">
          <div className="mb-2 flex items-center gap-2 text-accent"><Quote className="h-3.5 w-3.5" /><div className="h-2 w-20 rounded bg-accent/30" /></div>
          <div className="space-y-2"><div className="h-2 w-full rounded bg-fg/10" /><div className="h-2 w-4/5 rounded bg-fg/10" /></div>
        </div>
      </div>
      <div className="absolute -bottom-6 -left-4 hidden w-44 rounded-xl border border-border bg-surface p-3 shadow-md sm:block">
        <div className="grid grid-cols-3 gap-1.5">
          {Array.from({ length: 9 }, (_, i) => <div key={i} className={`h-4 rounded ${i % 4 === 0 ? 'bg-accent-soft' : 'bg-surface-2'}`} />)}
        </div>
      </div>
      <div className="absolute -right-3 -top-4 hidden rounded-full border border-border bg-surface p-2 text-positive shadow-md sm:block"><Check className="h-4 w-4" /></div>
    </div>
  );
}

export default async function WelcomePage() {
  const t = await getTranslations('site.home');
  const tp = await getTranslations('site.product');
  return (
    <>
      <section className="border-b border-border bg-surface-raised">
        <Container className="grid items-center gap-14 py-16 md:py-24 lg:grid-cols-[1.15fr_1fr]">
          <div>
            <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-accent">{t('eyebrow')}</p>
            <h1 className="font-display text-4xl leading-[1.08] tracking-[-0.025em] sm:text-6xl">{t('title')}</h1>
            <p className="mt-6 max-w-xl text-base leading-relaxed text-fg-muted sm:text-lg sm:leading-8">{t('lead')}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/signup" className={btn('primary', 'lg')}>{t('ctaPrimary')}<ArrowRight className="h-4 w-4" aria-hidden /></Link>
              <Link href="/product" className={btn('secondary', 'lg')}>{t('ctaSecondary')}</Link>
            </div>
            <p className="mt-5 text-ui text-fg-subtle">{t('note')}</p>
          </div>
          <HeroArt />
        </Container>
      </section>

      <Section title={t('pillarsTitle')} lead={t('pillarsLead')}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PRODUCT_SLUGS.map((s) => {
            const Icon = PRODUCT_ICON[s];
            return (
              <Link key={s} href={productHref(s)} className="group rounded-xl border border-border bg-surface p-6 shadow-sm transition-colors hover:border-border-strong hover:bg-surface-raised">
                <Icon className="mb-3 h-5 w-5 text-accent" aria-hidden />
                <h3 className="text-base font-semibold">{tp(`${s}.nav`)}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-fg-muted">{tp(`${s}.tag`)}</p>
              </Link>
            );
          })}
        </div>
      </Section>

      <Section title={t('citeTitle')} lead={t('citeLead')}>
        <ul className="grid gap-4 md:grid-cols-3">
          {(['c1', 'c2', 'c3'] as const).map((k) => (
            <li key={k} className="flex gap-3 rounded-xl border border-border bg-surface p-5 text-sm leading-relaxed text-fg-muted shadow-sm">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden />{t(k)}
            </li>
          ))}
        </ul>
      </Section>

      <Section title={t('trustTitle')} lead={t('trustLead')}>
        <div className="grid gap-4 md:grid-cols-3">
          {(['t1', 't2', 't3'] as const).map((k) => <Card key={k} title={t(`${k}t`)}>{t(`${k}b`)}</Card>)}
        </div>
        <Link href="/security" className={btn('secondary', 'md', 'mt-6')}>{t('trustLink')}<ArrowRight className="h-4 w-4" aria-hidden /></Link>
      </Section>

      <CtaBand title={t('finalTitle')} lead={t('finalLead')} />
    </>
  );
}
