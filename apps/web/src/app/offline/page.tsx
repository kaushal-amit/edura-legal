'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { WifiOff } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui';

// Shown by the service worker when a page cannot be loaded. Public and static: it never contains user data.
export default function OfflinePage() {
  const t = useTranslations('pwa.offline');
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-bg px-6 py-12 text-center">
      <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-lg border border-border bg-surface px-6 py-10 shadow-card">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
          <WifiOff className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="font-display text-2xl text-fg">{t('title')}</h1>
        <p className="text-ui leading-relaxed text-fg-muted">
          {t('description')}
        </p>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          <Button onClick={() => window.location.reload()}>{t('tryAgain')}</Button>
          <Link href="/" className={buttonVariants({ variant: 'ghost' })}>
            {t('goHome')}
          </Link>
        </div>
      </div>
    </div>
  );
}
