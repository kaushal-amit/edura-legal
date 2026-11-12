'use client';
import { useEffect } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ErrorState, buttonVariants } from '@/components/ui';

/** A page that throws while rendering shows this inside the normal app shell, with retry and a way home. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('ui');
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-4">
      <ErrorState description={t('errorBody')} onRetry={reset} />
      <Link href="/" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{t('backHome')}</Link>
    </div>
  );
}
