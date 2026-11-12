import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { FileQuestion } from 'lucide-react';

export default async function NotFound() {
  const t = await getTranslations('ui');
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-bg px-4 text-center">
      <div className="mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
        <FileQuestion className="h-6 w-6" aria-hidden />
      </div>
      <h1 className="font-display text-2xl font-semibold tracking-[-0.02em] text-fg">{t('notFoundTitle')}</h1>
      <p className="max-w-sm text-ui text-fg-muted">{t('notFoundBody')}</p>
      <Link href="/" className="mt-2 inline-flex h-8 items-center rounded-md bg-primary px-3 text-ui font-medium text-primary-fg hover:opacity-90">{t('backHome')}</Link>
    </main>
  );
}
