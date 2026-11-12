'use client';
// Phase 8 — I: asks for the password of protected PDF/Office uploads. Mounted on demand (no provider needed) so every
// uploader gets it through `api.upload`. The password is kept in memory for one retry and is never stored.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Lock } from 'lucide-react';
import { Button, Dialog, DialogContent, Field, Input } from '@/components/ui';
import en from '../../messages/en.json';

type Strings = Record<string, string>;
const DEFAULTS: Strings = {
  title: 'Password needed',
  description: 'These files are password-protected. Enter each password to upload them. Passwords are used once to read the file and are never stored.',
  incorrect: 'A password was not correct. Try again.',
  passwordFor: 'Password for {name}',
  continue: 'Upload',
  cancel: 'Cancel',
};
const t = (key: string, vars?: Record<string, string>): string => {
  const src = ((en as unknown as Record<string, Strings>).ingestP8 ?? {}) as Strings;
  let s = src[key] ?? DEFAULTS[key] ?? key;
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{${k}}`, v);
  return s;
};

function PasswordDialog({ fileNames, incorrect, onDone }: { fileNames: string[]; incorrect: boolean; onDone: (v: Record<string, string> | null) => void }) {
  const [open, setOpen] = useState(true);
  const [values, setValues] = useState<Record<string, string>>({});
  const finish = (v: Record<string, string> | null) => { setOpen(false); onDone(v); };
  const ready = fileNames.every((n) => (values[n] ?? '').length > 0);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) finish(null); }}>
      <DialogContent title={t('title')} description={t('description')}>
        <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) finish(values); }}>
          {incorrect && <p role="alert" className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{t('incorrect')}</p>}
          {fileNames.map((name, i) => (
            <Field key={name} label={t('passwordFor', { name })} htmlFor={`file-pw-${i}`}>
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
                <Input
                  id={`file-pw-${i}`} type="password" autoComplete="off" autoFocus={i === 0}
                  value={values[name] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
                />
              </div>
            </Field>
          ))}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => finish(null)}>{t('cancel')}</Button>
            <Button type="submit" disabled={!ready}>{t('continue')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Shows the dialog and resolves with { fileName: password }, or null when the user cancels. */
export function askFilePasswords(fileNames: string[], incorrect = false): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (v: Record<string, string> | null) => {
      resolve(v);
      setTimeout(() => { root.unmount(); host.remove(); }, 300);
    };
    root.render(<PasswordDialog fileNames={fileNames} incorrect={incorrect} onDone={done} />);
  });
}
