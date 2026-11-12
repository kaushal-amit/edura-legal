// Phase 8 — M: SMTP email transport (nodemailer) and the email-status helper behind the admin banner.
//   EMAIL_TRANSPORT=smtp  with SMTP_URL (smtp://user:pass@host:587, or smtps:// for implicit TLS)
//                         or SMTP_HOST (+ SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_SECURE=true).
// Nothing here logs credentials.
import nodemailer, { type Transporter } from 'nodemailer';
import type { EmailStatusDTO, EmailTransportName } from '@edura/shared';
import type { ChannelsEmailMessage, ChannelsEmailTransport } from './modules/channels.js';

const env = (k: string): string => (process.env[k] ?? '').trim();
const SMTP_TIMEOUT_MS = 20_000;

export type SmtpConfig = { url: string } | { host: string; port: number; secure: boolean; user?: string; pass?: string };

/** SMTP settings from the environment, or null when none are set. */
export function smtpConfigFromEnv(): SmtpConfig | null {
  const url = env('SMTP_URL');
  if (url) return { url };
  const host = env('SMTP_HOST');
  if (!host) return null;
  const secure = env('SMTP_SECURE').toLowerCase() === 'true';
  const port = Number(env('SMTP_PORT')) || (secure ? 465 : 587);
  const user = env('SMTP_USER');
  return { host, port, secure, ...(user ? { user, pass: env('SMTP_PASS') } : {}) };
}

const cache = new Map<string, Transporter>();
function transporterFor(cfg: SmtpConfig): Transporter {
  const key = JSON.stringify(cfg);
  let t = cache.get(key);
  if (!t) {
    const common = { connectionTimeout: SMTP_TIMEOUT_MS, greetingTimeout: SMTP_TIMEOUT_MS, socketTimeout: SMTP_TIMEOUT_MS };
    t = 'url' in cfg
      ? nodemailer.createTransport({ url: cfg.url, ...common })
      : nodemailer.createTransport({
        host: cfg.host, port: cfg.port, secure: cfg.secure, ...common,
        ...(cfg.user ? { auth: { user: cfg.user, pass: cfg.pass ?? '' } } : {}),
      });
    cache.set(key, t);
  }
  return t;
}

/** SMTP driver. The Message-ID, In-Reply-To and References headers are set so replies thread (and inbound mail matches). */
export function channelsSmtpTransport(cfg: SmtpConfig): ChannelsEmailTransport {
  return {
    name: 'smtp',
    async send(msg: ChannelsEmailMessage) {
      const info = await transporterFor(cfg).sendMail({
        from: msg.from, to: msg.to, replyTo: msg.replyTo ?? undefined, subject: msg.subject, text: msg.text,
        messageId: msg.messageId,
        ...(msg.inReplyTo ? { inReplyTo: msg.inReplyTo } : {}),
        ...(msg.references?.length ? { references: msg.references } : {}),
      });
      const rejected = (info.rejected ?? []) as unknown[];
      if (rejected.length) throw new Error(`SMTP server rejected the recipient (${rejected.length})`);
      return { status: 'sent' as const, providerId: info.messageId ?? msg.messageId };
    },
  };
}

/** What the admin banner and the Settings page need to know about outbound email. */
export function emailTransportStatus(): EmailStatusDTO {
  const asked = (env('EMAIL_TRANSPORT') || 'log').toLowerCase();
  const from = env('EMAIL_FROM') || 'Edura Legal <no-reply@edura.local>';
  let transport: EmailTransportName = 'log';
  let misconfigured = false;
  if (asked === 'smtp') {
    if (smtpConfigFromEnv()) transport = 'smtp'; else misconfigured = true;
  } else if (asked === 'postmark') {
    if (env('POSTMARK_SERVER_TOKEN')) transport = 'postmark'; else misconfigured = true;
  }
  const banner = transport === 'log';
  const message = misconfigured
    ? `EMAIL_TRANSPORT=${asked} is set but its settings are missing, so email is only being logged. Set ${asked === 'smtp' ? 'SMTP_URL (or SMTP_HOST)' : 'POSTMARK_SERVER_TOKEN'}.`
    : banner
      ? 'Email is not being sent. Outbound messages (task, review, sharing, intake and export emails) are only stored. Set EMAIL_TRANSPORT=smtp (SMTP_URL) or postmark to deliver them.'
      : `Email is delivered through ${transport}.`;
  return { transport, banner, misconfigured, message, from };
}

let warned = false;
/** Logs one warning (per process) when email will not leave the server. Call at API and worker startup. */
export function warnIfEmailNotDelivering(warn: (msg: string) => void): void {
  if (warned) return;
  const s = emailTransportStatus();
  if (s.banner) { warned = true; warn(`[email] ${s.message}`); }
}
