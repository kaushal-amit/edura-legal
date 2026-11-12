'use client';
/** Shared pieces of the Word and Outlook task panes: shell, connect screen, diff preview, citations. */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ClipboardPaste, FileText, Info, Link2, LogOut, Moon, Sun } from 'lucide-react';
import { ADDIN_DIALOG_MESSAGE, type Citation, type ProjectDTO } from '@edura/shared';
import { cn } from '@/lib/utils';
import { useTheme } from '@/lib/hooks';
import { Badge, Button, Input, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Spinner } from '@/components/ui';
import { CitationChip, citationLabel } from '@/components/assist/Markdown';
import { addinApi, addinErrorMessage, useAddinAuth } from './api';
import { wordDiff } from './diff';
import { supports } from './office';

export function Notice({ tone = 'info', children, className }: { tone?: 'info' | 'warn' | 'error'; children: React.ReactNode; className?: string }) {
  const Icon = tone === 'info' ? Info : AlertTriangle;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex gap-2 rounded-md border px-3 py-2 text-[12.5px] leading-snug',
        tone === 'info' && 'border-border bg-surface-2 text-fg-muted',
        tone === 'warn' && 'border-transparent bg-caution-soft text-caution',
        tone === 'error' && 'border-transparent bg-negative-soft text-negative',
        className,
      )}
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Header + scrollable body for a task pane. */
export function PaneShell({ title, children }: { title: string; children: React.ReactNode }) {
  const t = useTranslations('addin');
  const { me, signOut } = useAddinAuth();
  const { theme, toggle } = useTheme();
  return (
    <div className="flex h-dvh min-h-0 flex-col bg-bg text-fg">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="font-display text-lg leading-none">Edura</span>
          <span className="truncate text-xs text-fg-muted">{title}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" onClick={toggle} aria-label={theme === 'dark' ? t('useLightTheme') : t('useDarkTheme')}>
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          {me && (
            <Menu>
              <MenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent"
                  aria-label={t('account', { email: me.user.email })}
                >
                  {(me.user.name || me.user.email).slice(0, 1).toUpperCase()}
                </button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuLabel>{me.user.email}</MenuLabel>
                <MenuLabel className="pt-0 font-normal">{me.workspace.name}</MenuLabel>
                <MenuSeparator />
                <MenuItem onSelect={() => { void signOut(); }}><LogOut className="h-4 w-4" />{t('signOut')}</MenuItem>
              </MenuContent>
            </Menu>
          )}
        </div>
      </header>
      {me?.mockLlm && (
        <div className="shrink-0 border-b border-border bg-caution-soft px-3 py-1 text-[11.5px] text-caution">{t('mockAi')}</div>
      )}
      <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}

/** "Connect to Edura": the Office sign-in dialog, or a pairing code pasted from Settings. */
export function ConnectScreen({ product }: { product: 'Word' | 'Outlook' }) {
  const t = useTranslations('addin');
  const { connect, notice } = useAddinAuth();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'dialog' | 'code' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<Office.Dialog | null>(null);
  const canDialog = supports('DialogApi', '1.1') && typeof window.Office?.context?.ui?.displayDialogAsync === 'function';

  useEffect(() => () => { try { dialogRef.current?.close(); } catch { /* already closed */ } }, []);

  async function exchange(value: string, via: 'dialog' | 'code') {
    setBusy(via);
    setError(null);
    try {
      await connect(value);
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  function openDialog() {
    const office = window.Office!;
    setError(null);
    setBusy('dialog');
    office.context.ui.displayDialogAsync(`${window.location.origin}/addin/connect`, { height: 65, width: 35, displayInIframe: false }, (res) => {
      if (res.status !== office.AsyncResultStatus.Succeeded) {
        setBusy(null);
        setError(res.error?.code === 12007
          ? t('dialogAlreadyOpen')
          : t('dialogFailed', { message: res.error?.message || t('dialogCouldNotOpen') }));
        return;
      }
      const dialog = res.value;
      dialogRef.current = dialog;
      dialog.addEventHandler(office.EventType.DialogMessageReceived, (arg) => {
        const message = 'message' in arg ? String(arg.message) : '';
        try { dialog.close(); } catch { /* closed */ }
        dialogRef.current = null;
        let parsed: { type?: string; code?: string; error?: string } = {};
        try { parsed = JSON.parse(message) as typeof parsed; } catch { /* not ours */ }
        if (parsed.type !== ADDIN_DIALOG_MESSAGE) { setBusy(null); setError(t('unexpectedReply')); return; }
        if (parsed.error || !parsed.code) { setBusy(null); setError(parsed.error || t('signInCancelled')); return; }
        void exchange(parsed.code, 'dialog');
      });
      dialog.addEventHandler(office.EventType.DialogEventReceived, () => {
        dialogRef.current = null;
        setBusy((b) => (b === 'dialog' ? null : b));
      });
    });
  }

  return (
    <div className="flex h-dvh flex-col items-center justify-center bg-bg px-5 py-8 text-fg">
      <div className="w-full max-w-sm">
        <div className="font-display text-3xl">Edura</div>
        <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">
          {t('connectIntro', { product, what: product === 'Word' ? t('documents') : t('emailWord') })}
        </p>
        {notice && <Notice tone="warn" className="mt-4">{notice}</Notice>}
        <div className="mt-5 flex flex-col gap-3">
          {canDialog && (
            <Button size="lg" onClick={openDialog} loading={busy === 'dialog'} disabled={busy !== null}>
              <Link2 className="h-4 w-4" />{t('connectToEdura')}
            </Button>
          )}
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => { e.preventDefault(); if (code.trim()) void exchange(code, 'code'); }}
          >
            <label htmlFor="addin-code" className="text-xs font-medium text-fg-muted">
              {canDialog ? t('orPasteCode') : t('pasteCode')}
            </label>
            <div className="flex gap-2">
              <Input
                id="addin-code"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="ABCD2345"
                autoComplete="one-time-code"
                spellCheck={false}
                className="font-mono tracking-widest"
                maxLength={16}
              />
              <Button type="submit" variant="secondary" loading={busy === 'code'} disabled={busy !== null || code.trim().length < 6}>
                <ClipboardPaste className="h-4 w-4" />{t('connect')}
              </Button>
            </div>
          </form>
          {error && <Notice tone="error">{error}</Notice>}
        </div>
      </div>
    </div>
  );
}

/** Inline diff of a suggestion: deletions struck through, insertions underlined. */
export function DiffPreview({ original, replacement, className }: { original: string; replacement: string; className?: string }) {
  const t = useTranslations('addin');
  const parts = wordDiff(original, replacement);
  return (
    <p className={cn('whitespace-pre-wrap break-words text-[13px] leading-relaxed', className)}>
      {parts.map((p, i) => p.kind === 'same'
        ? <span key={i}>{p.text}</span>
        : p.kind === 'del'
          ? <del key={i} className="rounded-sm bg-negative-soft text-negative decoration-negative/70">{p.text}</del>
          : <ins key={i} className="rounded-sm bg-positive-soft text-positive no-underline underline-offset-2 [text-decoration-line:underline]">{p.text}</ins>)}
      {!replacement && <span className="ml-1 text-xs text-fg-muted">{t('deleteMark')}</span>}
    </p>
  );
}

/** Sources of a draft or answer, with their exact quotes. */
export function CitationList({ citations, onOpen, openLabel }: { citations: Citation[]; onOpen?: (c: Citation) => void; openLabel?: string }) {
  const t = useTranslations('addin');
  if (!citations.length) return null;
  return (
    <ol className="flex flex-col gap-2">
      {citations.map((c) => (
        <li key={c.index} className="rounded-md border border-border bg-surface p-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium">
            <CitationChip citation={c} onClick={onOpen ? () => onOpen(c) : undefined} className="translate-y-0" />
            <FileText className="h-3.5 w-3.5 text-fg-subtle" aria-hidden />
            <span className="min-w-0 truncate">{citationLabel(c)}</span>
            {onOpen && (
              <button type="button" className="ml-auto shrink-0 text-[11.5px] text-accent hover:underline" onClick={() => onOpen(c)}>
                {openLabel ?? t('show')}
              </button>
            )}
          </div>
          {c.quote && <blockquote className="mt-1.5 border-l-2 border-border-strong pl-2 text-[12px] leading-snug text-fg-muted">{c.quote.length > 400 ? c.quote.slice(0, 400) + '…' : c.quote}</blockquote>}
        </li>
      ))}
    </ol>
  );
}

/** Vault projects the user can read; `editable` keeps only the ones they can add files to. */
export function useAddinProjects(editable: boolean) {
  return useQuery({
    queryKey: ['addin', 'projects'],
    queryFn: () => addinApi.get<ProjectDTO[]>('/projects'),
    select: (ps) => (editable ? ps.filter((p) => p.permission !== 'view') : ps),
  });
}

export function LoadingPane({ label }: { label: string }) {
  return (
    <div className="flex h-dvh items-center justify-center gap-2 bg-bg text-sm text-fg-muted">
      <Spinner className="h-4 w-4" />{label}
    </div>
  );
}

export function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h2 className="text-[11.5px] font-semibold uppercase tracking-wide text-fg-subtle">{children}</h2>
      {action}
    </div>
  );
}

export { Badge };
