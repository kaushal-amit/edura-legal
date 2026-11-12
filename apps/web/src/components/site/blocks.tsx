import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ArrowRight } from 'lucide-react';
import { btn } from './cta';

export function Container({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1200px] px-4 sm:px-8 ${className}`}>{children}</div>;
}

export function PageHero({ eyebrow, title, lead, children }: { eyebrow?: string; title: string; lead: string; children?: React.ReactNode }) {
  return (
    <section className="border-b border-border bg-surface-raised">
      <Container className="py-14 md:py-20">
        {eyebrow && <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-accent">{eyebrow}</p>}
        <h1 className="max-w-3xl font-display text-4xl leading-[1.1] tracking-[-0.02em] sm:text-5xl">{title}</h1>
        <p className="mt-5 max-w-2xl text-base leading-relaxed text-fg-muted sm:text-lg sm:leading-8">{lead}</p>
        {children && <div className="mt-8 flex flex-wrap gap-3">{children}</div>}
      </Container>
    </section>
  );
}

export function Section({ title, lead, children, id }: { title?: string; lead?: string; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} className="pt-16 md:pt-20">
      <Container>
        {title && <h2 className="font-display text-2xl tracking-[-0.01em] sm:text-3xl">{title}</h2>}
        {lead && <p className="mt-3 max-w-2xl text-base text-fg-muted">{lead}</p>}
        <div className={title ? 'mt-8' : ''}>{children}</div>
      </Container>
    </section>
  );
}

export function Card({ title, children, icon, className = '' }: { title: string; children: React.ReactNode; icon?: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-border bg-surface p-6 shadow-sm ${className}`}>
      {icon && <div className="mb-3 text-accent">{icon}</div>}
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="mt-2 text-sm leading-relaxed text-fg-muted">{children}</div>
    </div>
  );
}

export function Checklist({ items }: { items: string[] }) {
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i} className="flex gap-3 text-base text-fg-muted">
          <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
          <span>{i}</span>
        </li>
      ))}
    </ul>
  );
}

/** Closing call to action, shared by the product pages. */
export async function CtaBand({ title, lead }: { title: string; lead: string }) {
  const t = await getTranslations('site.common');
  return (
    <section className="pt-20">
      <Container>
        <div className="rounded-2xl border border-border bg-accent-soft px-6 py-10 sm:px-12 sm:py-14">
          <h2 className="max-w-2xl font-display text-2xl sm:text-3xl">{title}</h2>
          <p className="mt-3 max-w-2xl text-base text-fg-muted">{lead}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/signup" className={btn('primary', 'md')}>{t('getStarted')}<ArrowRight className="h-4 w-4" aria-hidden /></Link>
            <Link href="/pricing" className={btn('secondary', 'md')}>{t('viewPricing')}</Link>
          </div>
        </div>
      </Container>
    </section>
  );
}
