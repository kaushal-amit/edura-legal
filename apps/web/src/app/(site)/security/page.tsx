import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Bell, ClipboardCheck, Database, EyeOff, Globe, KeyRound, Lock, ScrollText, ShieldAlert, Users } from 'lucide-react';
import { Card, CtaBand, PageHero, Section } from '@/components/site/blocks';
import { btn } from '@/components/site/cta';
import { pageMeta } from '@/components/site/meta';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site.security');
  return pageMeta(t('title'), t('metaDescription'), '/security');
}

const CARDS = [
  { k: 's1', Icon: Lock }, { k: 's2', Icon: Users }, { k: 's3', Icon: EyeOff }, { k: 's4', Icon: KeyRound },
  { k: 's5', Icon: ScrollText }, { k: 's6', Icon: ShieldAlert }, { k: 's7', Icon: Database }, { k: 's8', Icon: Globe },
] as const;

export default async function SecurityPage() {
  const t = await getTranslations('site.security');
  const th = await getTranslations('site.home');
  return (
    <>
      <PageHero title={t('title')} lead={t('lead')} />
      <Section>
        <div className="grid gap-4 md:grid-cols-2">
          {CARDS.map(({ k, Icon }) => <Card key={k} title={t(`${k}t`)} icon={<Icon className="h-5 w-5" aria-hidden />}>{t(`${k}b`)}</Card>)}
        </div>
      </Section>
      <Section title={t('aiTitle')}>
        <p className="max-w-2xl text-base leading-relaxed text-fg-muted">{t('aiBody')}</p>
        <Link href="/legal/ai-terms" className={btn('secondary', 'md', 'mt-5')}>{t('aiLink')}</Link>
      </Section>
      <Section>
        <div className="grid gap-4 md:grid-cols-2">
          {([['orgTitle', 'orgBody', ClipboardCheck], ['reportTitle', 'reportBody', Bell]] as const).map(([ti, bo, Icon]) => (
            <div key={ti} className="rounded-xl border border-dashed border-border-strong bg-surface-raised p-6">
              <Icon className="mb-3 h-5 w-5 text-caution" aria-hidden />
              <h3 className="text-base font-semibold">{t(ti)}</h3>
              <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t(bo)}</p>
              <span className="mt-3 inline-block rounded-full bg-caution-soft px-2.5 py-0.5 text-xs font-medium text-caution">{t('operatorMark')}</span>
            </div>
          ))}
        </div>
      </Section>
      <Section title={t('subTitle')} lead={t('subBody')}>
        <Link href="/security/subprocessors" className={btn('secondary', 'md')}>{t('subLink')}</Link>
      </Section>
      <CtaBand title={th('finalTitle')} lead={th('finalLead')} />
    </>
  );
}
