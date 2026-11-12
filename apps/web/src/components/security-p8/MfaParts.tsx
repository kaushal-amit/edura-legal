'use client';
// Phase 8 — S: pieces shared by the sign-in MFA step and Settings → Two-factor.
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Download, ExternalLink } from 'lucide-react';
import { passwordProblem, passwordScore, type MfaEnrolStartDTO } from '@edura/shared';
import { Button, Field, Input } from '@/components/ui';
import { cn } from '@/lib/utils';
import { encodeQr, qrSvgPath } from './qr';

/** QR code for the otpauth URI (rendered locally, nothing leaves the browser). */
export function OtpQr({ uri, className }: { uri: string; className?: string }) {
  const t = useTranslations('securityP8.mfa');
  const qr = useMemo(() => encodeQr(uri), [uri]);
  if (!qr) return null;
  const { path, viewBox } = qrSvgPath(qr);
  return (
    <svg role="img" aria-label={t('qrLabel')} viewBox={viewBox} className={cn('h-44 w-44 rounded-md bg-white p-0', className)} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

const groupKey = (s: string) => s.replace(/(.{4})/g, '$1 ').trim();

/** QR, manual key and an "open in app" link for a pending enrolment. */
export function EnrolSecret({ enrol }: { enrol: MfaEnrolStartDTO }) {
  const t = useTranslations('securityP8.mfa');
  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
      <OtpQr uri={enrol.otpauthUri} />
      <div className="min-w-0 flex-1 space-y-2 text-ui">
        <p className="text-fg-muted">{t('scanHint')}</p>
        <div>
          <div className="text-2xs font-medium uppercase tracking-wide text-fg-subtle">{t('manualKey')}</div>
          <div className="mt-1 flex items-center gap-2">
            <code className="break-all rounded bg-surface-2 px-2 py-1 font-mono text-xs">{groupKey(enrol.secret)}</code>
            <Button type="button" variant="ghost" size="icon" aria-label={t('copyKey')} onClick={() => void copyText(enrol.secret, t('copied'), t('copyFailed'))}>
              <Copy className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <a href={enrol.otpauthUri} className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline">
          <ExternalLink className="h-3.5 w-3.5" /> {t('openApp')}
        </a>
      </div>
    </div>
  );
}

export async function copyText(text: string, done: string, failed = 'Could not copy to the clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error(failed);
  }
}

/** One-time display of recovery codes with copy and download. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const t = useTranslations('securityP8.mfa');
  const download = () => {
    const blob = new Blob([`Edura Legal recovery codes\n\n${codes.join('\n')}\n\nEach code works once.\n`], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'edura-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="rounded-md border border-border bg-surface-2 p-3">
      <p className="text-ui text-fg-muted">{t('recoveryBody')}</p>
      <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-sm" aria-label={t('recoveryCodes')}>
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="mt-3 flex gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => void copyText(codes.join('\n'), t('copied'), t('copyFailed'))}><Copy className="h-3.5 w-3.5" /> {t('copy')}</Button>
        <Button type="button" variant="secondary" size="sm" onClick={download}><Download className="h-3.5 w-3.5" /> {t('download')}</Button>
      </div>
    </div>
  );
}

/** A 6-digit (or recovery) code input. */
export function CodeInput({ id, value, onChange, allowRecovery, autoFocus, invalid }: { id: string; value: string; onChange: (v: string) => void; allowRecovery?: boolean; autoFocus?: boolean; invalid?: boolean }) {
  return (
    <Input
      id={id} value={value} autoFocus={autoFocus} aria-invalid={invalid || undefined} autoComplete="one-time-code" inputMode={allowRecovery ? 'text' : 'numeric'}
      maxLength={allowRecovery ? 20 : 6} className="font-mono tracking-widest"
      onChange={(e) => onChange(allowRecovery ? e.target.value : e.target.value.replace(/\D/g, ''))}
    />
  );
}

/** New-password field with the policy check and a strength meter. Reports the current problem (or null). */
export function NewPasswordField({ id, label, value, onChange, email, name }: {
  id: string; label: string; value: string; onChange: (v: string) => void; email?: string; name?: string;
}) {
  const t = useTranslations('securityP8.password');
  const [touched, setTouched] = useState(false);
  const problem = value ? passwordProblem(value, { email, name }) : null;
  const score = passwordScore(value);
  const labels = [t('weak'), t('weak'), t('fair'), t('good'), t('strong')];
  return (
    <Field label={label} htmlFor={id} hint={touched && problem ? <span className="text-negative">{problem}</span> : t('hint')}>
      <Input id={id} type="password" autoComplete="new-password" required value={value} onChange={(e) => onChange(e.target.value)} onBlur={() => setTouched(true)} aria-invalid={!!problem && touched} />
      {value && (
        <div className="mt-1.5 flex items-center gap-2" aria-live="polite">
          <div className="flex flex-1 gap-1" aria-hidden>
            {[1, 2, 3, 4].map((i) => (
              <span key={i} className={cn('h-1 flex-1 rounded-full', i <= (problem ? 1 : score) ? (problem || score <= 1 ? 'bg-negative' : score === 2 ? 'bg-caution' : 'bg-positive') : 'bg-surface-3')} />
            ))}
          </div>
          <span className="text-2xs text-fg-subtle">{problem ? t('weak') : labels[score]}</span>
        </div>
      )}
    </Field>
  );
}
