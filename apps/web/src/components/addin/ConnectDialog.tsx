'use client';
/**
 * /addin/connect: opened by the task pane with Office.context.ui.displayDialogAsync. It is a top-level
 * window, so the normal cookie (or SSO) sign-in works. It creates a one-time pairing code and hands it
 * to the pane with messageParent. Opened directly in a browser, it shows the code to paste instead.
 */
import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { ADDIN_DIALOG_MESSAGE, type MeDTO } from '@edura/shared';
import { Button, Spinner } from '@/components/ui';
import { officeRuntime } from './office';
import { Notice } from './ui';

type State =
  | { step: 'loading' }
  | { step: 'sent' }
  | { step: 'show'; code: string; expiresAt: string }
  | { step: 'error'; message: string };

export function ConnectDialog() {
  const [state, setState] = useState<State>({ step: 'loading' });
  const [me, setMe] = useState<MeDTO | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const rt = await officeRuntime('dialog');
      const meRes = await fetch('/api/auth/me', { credentials: 'include' });
      if (meRes.status === 401) {
        window.location.href = '/login?next=' + encodeURIComponent('/addin/connect' + window.location.search);
        return;
      }
      if (!meRes.ok) throw new Error('Edura is not reachable right now. Try again in a moment.');
      const who = await meRes.json() as MeDTO;
      if (alive) setMe(who);
      const res = await fetch('/api/auth/addin/code', { method: 'POST', credentials: 'include' });
      const body = await res.json().catch(() => ({})) as { code?: string; expiresAt?: string; message?: string };
      const ui = window.Office?.context?.ui;
      const inDialog = (rt.harness || rt.host !== null || window.opener) && typeof ui?.messageParent === 'function';
      if (!res.ok || !body.code) {
        const message = body.message || 'Could not create a pairing code.';
        if (inDialog) { try { ui!.messageParent(JSON.stringify({ type: ADDIN_DIALOG_MESSAGE, error: message })); } catch { /* show below */ } }
        if (alive) setState({ step: 'error', message });
        return;
      }
      if (inDialog) {
        try {
          ui!.messageParent(JSON.stringify({ type: ADDIN_DIALOG_MESSAGE, code: body.code }));
          if (alive) setState({ step: 'sent' });
          return;
        } catch { /* not in a dialog after all: show the code */ }
      }
      if (alive) setState({ step: 'show', code: body.code, expiresAt: body.expiresAt ?? '' });
    })().catch((e: Error) => { if (alive) setState({ step: 'error', message: e.message }); });
    return () => { alive = false; };
  }, []);

  async function copy(code: string) {
    try { await navigator.clipboard.writeText(code); setCopied(true); } catch { /* select manually */ }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg px-5 py-10 text-fg">
      <div className="w-full max-w-sm">
        <div className="font-display text-3xl">Edura</div>
        <h1 className="mt-1 text-[15px] font-medium">Connect the Office add-in</h1>
        {me && <p className="mt-1 text-[13px] text-fg-muted">Signed in as {me.user.email} ({me.workspace.name}).</p>}
        <div className="mt-5">
          {state.step === 'loading' && <p className="flex items-center gap-2 text-sm text-fg-muted"><Spinner className="h-4 w-4" />Creating a secure pairing code…</p>}
          {state.step === 'sent' && (
            <Notice><span className="flex items-center gap-1.5"><Check className="h-4 w-4 text-positive" />Connected. This window will close; you can close it yourself if it stays open.</span></Notice>
          )}
          {state.step === 'show' && (
            <div className="flex flex-col gap-3">
              <p className="text-[13px] text-fg-muted">Paste this one-time code into the Edura add-in in Word or Outlook. It works once and expires in 10 minutes.</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border border-border bg-surface px-3 py-2 text-center font-mono text-2xl tracking-[0.3em]" aria-label="Pairing code">{state.code}</code>
                <Button variant="secondary" onClick={() => void copy(state.code)} aria-label="Copy code">{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</Button>
              </div>
            </div>
          )}
          {state.step === 'error' && <Notice tone="error">{state.message}</Notice>}
        </div>
      </div>
    </div>
  );
}
