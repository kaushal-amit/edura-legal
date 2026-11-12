'use client';
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Button, Dialog, DialogContent } from '@/components/ui';

/**
 * In-app replacement for window.confirm. Mount <ConfirmHost /> once (Providers does), then in any client component:
 *   const ask = useConfirm();
 *   onClick={() => ask(t('confirmDelete')).then((ok) => ok && remove.mutate())}
 */
export interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  /** Style the confirm button as destructive (default true). */
  danger?: boolean;
}
interface Pending extends ConfirmOptions { message: string; resolve: (ok: boolean) => void }

let opener: ((p: Pending) => void) | null = null;

export function confirmAsync(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!opener) { resolve(false); return; }
    opener({ ...opts, message, resolve });
  });
}

export function useConfirm(): typeof confirmAsync {
  return confirmAsync;
}

export function ConfirmHost() {
  const t = useTranslations('confirmDialog');
  const tc = useTranslations('common');
  const [queue, setQueue] = React.useState<Pending[]>([]);
  React.useEffect(() => {
    opener = (p) => setQueue((q) => [...q, p]);
    return () => { opener = null; };
  }, []);
  const current = queue[0];
  const settle = (ok: boolean) => {
    if (!current) return;
    current.resolve(ok);
    setQueue((q) => q.slice(1));
  };
  return (
    <Dialog open={!!current} onOpenChange={(o) => { if (!o) settle(false); }}>
      {current && (
        <DialogContent
          title={current.title ?? t('title')}
          className="w-[min(440px,calc(100vw-32px))]"
          footer={(
            <>
              <Button variant="ghost" onClick={() => settle(false)}>{tc('cancel')}</Button>
              <Button variant={current.danger === false ? 'primary' : 'danger'} onClick={() => settle(true)} autoFocus>
                {current.confirmLabel ?? t('confirm')}
              </Button>
            </>
          )}
        >
          <p className="whitespace-pre-line text-ui leading-relaxed text-fg-muted">{current.message}</p>
        </DialogContent>
      )}
    </Dialog>
  );
}
