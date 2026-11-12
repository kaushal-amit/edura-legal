import Link from 'next/link';
import { cookies } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { ChevronDown, Menu } from 'lucide-react';
import { PRODUCT_ICON, PRODUCT_SLUGS, productHref } from './products';
import { btn } from './cta';

const link = 'rounded-md px-3 py-2 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg';

/** Public top nav. Dropdowns open on hover and keyboard focus (CSS only); the phone menu is a <details>. No client JS. */
export async function SiteHeader() {
  const t = await getTranslations('site');
  const tp = await getTranslations('site.product');
  const signedIn = (await cookies()).has('edura_session');
  const resources = [
    { href: '/changelog', label: t('nav.changelog') }, { href: '/academy', label: t('nav.academy') },
    { href: '/status', label: t('nav.status') },
  ];
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-bg/90 backdrop-blur supports-[backdrop-filter]:bg-bg/80">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">{t('nav.skip')}</a>
      <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-2 px-4 sm:px-8">
        <Link href="/welcome" className="mr-4 font-display text-xl font-semibold tracking-[-0.02em]">Edura <span className="text-fg-subtle">Legal</span></Link>
        <nav aria-label={t('nav.primary')} className="hidden flex-1 items-center gap-1 lg:flex">
          <div className="group relative">
            <Link href="/product" className={`${link} inline-flex items-center gap-1`}>{t('nav.product')}<ChevronDown className="h-3.5 w-3.5" aria-hidden /></Link>
            <div className="invisible absolute left-0 top-full z-50 w-[560px] pt-2 opacity-0 transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface p-2 shadow-lg">
                {PRODUCT_SLUGS.map((s) => {
                  const Icon = PRODUCT_ICON[s];
                  return (
                    <Link key={s} href={productHref(s)} className="flex gap-3 rounded-lg p-3 hover:bg-surface-2">
                      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden />
                      <span><span className="block text-sm font-medium">{tp(`${s}.nav`)}</span><span className="line-clamp-2 block text-xs text-fg-muted">{tp(`${s}.tag`)}</span></span>
                    </Link>
                  );
                })}
              </div>
            </div>
          </div>
          <Link href="/security" className={link}>{t('nav.security')}</Link>
          <Link prefetch={false} href="/developers" className={link}>{t('nav.developers')}</Link>
          <Link href="/pricing" className={link}>{t('nav.pricing')}</Link>
          <div className="group relative">
            <button type="button" className={`${link} inline-flex items-center gap-1`} aria-haspopup="true">{t('nav.resources')}<ChevronDown className="h-3.5 w-3.5" aria-hidden /></button>
            <div className="invisible absolute left-0 top-full z-50 w-56 pt-2 opacity-0 transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
              <div className="rounded-xl border border-border bg-surface p-1.5 shadow-lg">
                {resources.map((r) => <Link key={r.href} href={r.href} className="block rounded-md px-3 py-2 text-sm hover:bg-surface-2">{r.label}</Link>)}
              </div>
            </div>
          </div>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {!signedIn && <Link href="/login" className={btn('ghost', 'sm', 'hidden sm:inline-flex')}>{t('nav.signIn')}</Link>}
          <Link href={signedIn ? '/' : '/signup'} className={btn('primary', 'sm')}>{signedIn ? 'Edura' : t('nav.getStarted')}</Link>
          <details className="group relative lg:hidden">
            <summary className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-md border border-border-strong bg-surface [&::-webkit-details-marker]:hidden" aria-label={t('nav.openMenu')}>
              <Menu className="h-4 w-4" aria-hidden />
            </summary>
            <nav aria-label={t('nav.primary')} className="absolute right-0 top-full mt-2 max-h-[80vh] w-[min(320px,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-border bg-surface p-2 shadow-lg">
              <Link href="/product" className="block rounded-md px-3 py-2 text-sm font-medium hover:bg-surface-2">{t('nav.product')}</Link>
              <div className="mb-1 ml-3 border-l border-border pl-2">
                {PRODUCT_SLUGS.map((s) => <Link key={s} href={productHref(s)} className="block rounded-md px-3 py-1.5 text-sm text-fg-muted hover:bg-surface-2">{tp(`${s}.nav`)}</Link>)}
              </div>
              {[['/security', t('nav.security')], ['/developers', t('nav.developers')], ['/pricing', t('nav.pricing')], ...resources.map((r) => [r.href, r.label] as const)].map(([href, label], i) => (
                <Link key={i} href={href} className="block rounded-md px-3 py-2 text-sm hover:bg-surface-2">{label}</Link>
              ))}
              {!signedIn && <Link href="/login" className="block rounded-md px-3 py-2 text-sm hover:bg-surface-2">{t('nav.signIn')}</Link>}
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}
