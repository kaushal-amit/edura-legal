// Public pages (no session): the intake request portal. Outside the signed-in app shell.
import { getTranslations } from 'next-intl/server';

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations('portal');
  return (
    <div className="min-h-full bg-bg">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-4">
          <div className="font-display text-xl">Edura <span className="text-fg-subtle">Legal</span></div>
          <span className="text-xs text-fg-subtle">{t('requestsToLegal')}</span>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 pb-16 pt-8 md:pt-12">{children}</main>
    </div>
  );
}
