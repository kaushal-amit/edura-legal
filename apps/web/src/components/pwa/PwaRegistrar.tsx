'use client';
import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

/** Service worker and install UI. Mounted once in the signed-in app layout. Production only, unless NEXT_PUBLIC_ENABLE_SW=1. */
const DISMISS_KEY = 'edura-install-dismissed';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function swEnabled(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.NEXT_PUBLIC_ENABLE_SW === '1';
}

function readDismissed(): boolean {
  try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
}

function rememberDismissed(): void {
  try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* private window: the prompt simply returns */ }
}

export function PwaRegistrar() {
  const t = useTranslations('pwa');
  const tRef = useRef(t);
  tRef.current = t;
  useEffect(() => {
    if (!swEnabled() || !('serviceWorker' in navigator)) return;

    let reloading = false;
    let reg: ServiceWorkerRegistration | null = null;

    // A new worker took over after the user chose "Reload" (or after a restart). Reload once.
    const onControllerChange = () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    const offerUpdate = () => {
      toast(tRef.current('updateReady'), {
        id: 'sw-update',
        duration: Infinity,
        action: {
          label: tRef.current('reload'),
          onClick: () => reg?.waiting?.postMessage({ type: 'SKIP_WAITING' }),
        },
      });
    };

    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((r) => {
      reg = r;
      if (r.waiting && navigator.serviceWorker.controller) offerUpdate();
      r.addEventListener('updatefound', () => {
        const next = r.installing;
        next?.addEventListener('statechange', () => {
          if (next.state === 'installed' && navigator.serviceWorker.controller) offerUpdate();
        });
      });
    }).catch(() => {
      // Registration can fail on plain http or in private windows. The app works without it.
    });

    return () => navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
  }, []);

  useEffect(() => {
    if (!swEnabled()) return;
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches
      || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone || readDismissed()) return;

    let deferred: BeforeInstallPromptEvent | null = null;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      deferred = e as BeforeInstallPromptEvent;
      toast(tRef.current('installPrompt'), {
        id: 'pwa-install',
        duration: 15000,
        action: {
          label: tRef.current('install'),
          onClick: () => {
            const ev = deferred;
            if (!ev) return;
            void ev.prompt().then(() => ev.userChoice).then((choice) => {
              if (choice.outcome === 'dismissed') rememberDismissed();
              deferred = null;
            });
          },
        },
        onDismiss: () => rememberDismissed(),
      });
    };
    const onInstalled = () => {
      rememberDismissed();
      toast.success(tRef.current('installed'));
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  return null;
}
