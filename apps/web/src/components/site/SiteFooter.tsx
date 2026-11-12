import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { LEGAL_DOCS, LEGAL_KEY, PRODUCT_SLUGS, productHref } from './products';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ThemeToggle } from './ThemeToggle';

const h = 'mb-3 text-xs font-semibold uppercase tracking-wide text-fg-subtle';
const a = 'block py-1 text-sm text-fg-muted hover:text-fg';

export async function SiteFooter() {
  const t = await getTranslations('site');
  const tp = await getTranslations('site.product');
  const tl = await getTranslations('site.legal');
  return (
    <footer className="mt-24 border-t border-border bg-surface-sunken">
      <div className="mx-auto grid max-w-[1200px] gap-10 px-4 py-12 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <div className="font-display text-xl font-semibold">Edura <span className="text-fg-subtle">Legal</span></div>
          <p className="mt-3 max-w-xs text-sm text-fg-muted">{t('footer.tagline')}</p>
        </div>
        <nav aria-label={t('footer.product')}>
          <div className={h}>{t('footer.product')}</div>
          {PRODUCT_SLUGS.map((s) => <Link key={s} href={productHref(s)} className={a}>{tp(`${s}.nav`)}</Link>)}
        </nav>
        <nav aria-label={t('footer.company')}>
          <div className={h}>{t('footer.company')}</div>
          <Link href="/security" className={a}>{t('nav.security')}</Link>
          <Link href="/security/subprocessors" className={a}>{t('security.subTitle')}</Link>
          <Link prefetch={false} href="/developers" className={a}>{t('nav.developers')}</Link>
          <Link href="/pricing" className={a}>{t('nav.pricing')}</Link>
          <Link href="/academy" className={a}>{t('nav.academy')}</Link>
          <Link href="/changelog" className={a}>{t('nav.changelog')}</Link>
          <Link href="/status" className={a}>{t('nav.status')}</Link>
        </nav>
        <nav aria-label={t('footer.legal')}>
          <div className={h}>{t('footer.legal')}</div>
          {LEGAL_DOCS.map((d) => <Link key={d} href={`/legal/${d}`} className={a}>{tl(LEGAL_KEY[d])}</Link>)}
        </nav>
      </div>
      <div className="border-t border-border">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-4 py-5 sm:px-8">
          <p className="text-ui text-fg-subtle">&copy; {new Date().getFullYear()} {t('footer.rights')}</p>
          <div className="flex items-center gap-3"><LanguageSwitcher /><ThemeToggle /></div>
        </div>
      </div>
    </footer>
  );
}
