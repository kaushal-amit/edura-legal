'use client';
/**
 * Office.js runtime for the task panes. The add-in layout loads office.js from Microsoft's CDN; this
 * module waits for it, asks Office which host we are in, and, only when `?harness=1` is set and we are
 * NOT inside a real Office host, installs the in-memory fake from ./harness so the panes can be
 * exercised in an ordinary browser.
 */

export type AddinKind = 'word' | 'outlook' | 'dialog';

export interface AddinRuntime {
  /** The Office host we are running in ('word' / 'outlook'), or null outside Office. */
  host: 'word' | 'outlook' | null;
  /** true when the in-browser fake replaced Office.js (never inside real Office). */
  harness: boolean;
  /** true when office.js could not be loaded at all (offline, blocked). */
  officeMissing: boolean;
}

declare global {
  interface Window {
    Office?: typeof Office;
    Word?: typeof Word;
  }
}

const OFFICE_WAIT_MS = 8000;
const READY_WAIT_MS = 6000;

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForOfficeGlobal(): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < OFFICE_WAIT_MS) {
    if (typeof window.Office?.onReady === 'function') return true;
    if (document.querySelector('script[data-office-failed]')) return false;
    await sleep(50);
  }
  return typeof window.Office?.onReady === 'function';
}

function mapHost(h: unknown): 'word' | 'outlook' | null {
  const s = String(h ?? '').toLowerCase();
  if (s === 'word' || s === 'document') return 'word';
  if (s === 'outlook' || s === 'mailbox') return 'outlook';
  return null;
}

export function harnessRequested(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('harness') === '1';
}

let runtime: Promise<AddinRuntime> | null = null;

export function officeRuntime(kind: AddinKind): Promise<AddinRuntime> {
  runtime ??= (async (): Promise<AddinRuntime> => {
    const loaded = await waitForOfficeGlobal();
    let host: AddinRuntime['host'] = null;
    let inOffice = false;
    if (loaded) {
      try {
        const info = await Promise.race([
          window.Office!.onReady(),
          sleep(READY_WAIT_MS).then(() => null),
        ]);
        host = mapHost(info?.host);
        // A dialog opened by a real add-in reports its host too.
        inOffice = host !== null || (info !== null && info.host != null);
      } catch {
        host = null;
      }
    }
    if (!inOffice && harnessRequested()) {
      const { installHarness } = await import('./harness/install');
      installHarness(kind);
      return { host: kind === 'dialog' ? null : kind, harness: true, officeMissing: !loaded };
    }
    return { host, harness: false, officeMissing: !loaded };
  })();
  return runtime;
}

/** `Office.context.requirements.isSetSupported`, false when unavailable. */
export function supports(set: string, version: string): boolean {
  try {
    return window.Office?.context?.requirements?.isSetSupported(set, version) === true;
  } catch {
    return false;
  }
}

/** Promise wrapper for Office's callback-style async methods. */
export function officeAsync<T>(call: (cb: (r: Office.AsyncResult<T>) => void) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    try {
      call((r) => {
        if (r.status === window.Office!.AsyncResultStatus.Succeeded) resolve(r.value);
        else reject(new Error(r.error?.message || 'Office could not complete the request'));
      });
    } catch (e) {
      reject(e as Error);
    }
  });
}

/** Open a URL in the user's browser (outside the task pane). */
export function openInBrowser(url: string): void {
  const abs = new URL(url, window.location.origin).toString();
  try {
    if (supports('OpenBrowserWindowApi', '1.1') && window.Office?.context?.ui?.openBrowserWindow) {
      window.Office.context.ui.openBrowserWindow(abs);
      return;
    }
  } catch { /* fall back */ }
  window.open(abs, '_blank', 'noopener,noreferrer');
}
