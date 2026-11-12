'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { WifiOff } from 'lucide-react';
import { Button } from '@/components/ui';

// Shown by the service worker when a page cannot be loaded. Public and static: it never contains user data.
export default function OfflinePage() {
  const t = useTranslations('pwa.offline');
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-bg px-6 py-12 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
        <WifiOff className="h-5 w-5" aria-hidden="true" />
      </div>
      <h1 className="font-display text-3xl text-fg">{t('title')}</h1>
      <p className="max-w-sm text-sm leading-relaxed text-fg-muted">
        {t('description')}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button onClick={() => window.location.reload()}>{t('tryAgain')}</Button>
        <Link href="/" className="rounded-md px-3 py-2 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg">
          {t('goHome')}
        </Link>
      </div>
    </div>
  );
}
