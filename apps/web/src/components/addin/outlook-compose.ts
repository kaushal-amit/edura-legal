'use client';
// Phase 8 — W: Outlook compose mode (reading the draft being written, replacing its body) and creating a new Outlook draft.
// In the real Outlook host `displayNewMessageForm` opens the compose window; from Word there is no mailbox object, so the
// draft opens in Outlook on the web instead (the harness simulates `displayNewMessageForm` in both panes).
import { ADDIN_EMAIL_MAX_CHARS, type AddinEmailInput } from '@edura/shared';
import { officeAsync, openInBrowser } from './office';

type Details = { displayName?: string; emailAddress?: string };
type ComposeField<T> = { getAsync(cb: (r: Office.AsyncResult<T>) => void): void };
interface ComposeItem {
  itemType?: string;
  subject: ComposeField<string>;
  to?: ComposeField<Details[]>;
  cc?: ComposeField<Details[]>;
  body: {
    getAsync(coercion: unknown, cb: (r: Office.AsyncResult<string>) => void): void;
    setAsync(data: string, opts: unknown, cb: (r: Office.AsyncResult<void>) => void): void;
  };
  getAttachmentsAsync?(cb: (r: Office.AsyncResult<{ name: string; isInline?: boolean }[]>) => void): void;
}

function item(): ComposeItem | null {
  return (window.Office?.context?.mailbox?.item ?? null) as unknown as ComposeItem | null;
}

/** true when the open item is a message being composed (its subject is an async field, not a string). */
export function isComposeItem(): boolean {
  const it = item();
  return !!it && typeof it.subject === 'object' && it.subject !== null && typeof it.subject.getAsync === 'function';
}

const addr = (a: Details): string => {
  const name = (a.displayName ?? '').trim();
  const mail = (a.emailAddress ?? '').trim();
  return name && mail && name !== mail ? `${name} <${mail}>` : name || mail;
};

export interface ComposeDraft { email: AddinEmailInput; attachmentNames: string[]; truncated: boolean }

export async function readOutlookCompose(): Promise<ComposeDraft | null> {
  const it = item();
  if (!it || !isComposeItem()) return null;
  const O = window.Office!;
  const [subject, to, cc, raw] = await Promise.all([
    officeAsync<string>((cb) => it.subject.getAsync(cb)),
    it.to ? officeAsync<Details[]>((cb) => it.to!.getAsync(cb)) : Promise.resolve([] as Details[]),
    it.cc ? officeAsync<Details[]>((cb) => it.cc!.getAsync(cb)) : Promise.resolve([] as Details[]),
    officeAsync<string>((cb) => it.body.getAsync(O.CoercionType.Text, cb)),
  ]);
  let attachmentNames: string[] = [];
  if (typeof it.getAttachmentsAsync === 'function') {
    try {
      const list = await officeAsync<{ name: string; isInline?: boolean }[]>((cb) => it.getAttachmentsAsync!(cb));
      attachmentNames = list.filter((a) => !a.isInline).map((a) => a.name);
    } catch { /* attachments unavailable: the review treats the draft as having none */ }
  }
  const truncated = raw.length > ADDIN_EMAIL_MAX_CHARS;
  return {
    email: {
      subject: subject ?? '', from: (O.context.mailbox as { userProfile?: { emailAddress?: string } }).userProfile?.emailAddress ?? '',
      to: (to ?? []).map(addr).filter(Boolean), cc: (cc ?? []).map(addr).filter(Boolean), date: null,
      body: truncated ? raw.slice(0, ADDIN_EMAIL_MAX_CHARS) : raw,
    },
    attachmentNames, truncated,
  };
}

/** Replace the body of the draft being composed (plain text). */
export async function setComposeBody(text: string): Promise<void> {
  const it = item();
  if (!it || !isComposeItem()) throw new Error('Open a new message first');
  await officeAsync<void>((cb) => it.body.setAsync(text, { coercionType: window.Office!.CoercionType.Text }, cb));
}

export interface NewMessage {
  subject?: string;
  to?: string[];
  htmlBody: string;
  /** Plain-text version, used when the draft has to open in Outlook on the web. */
  textBody: string;
}

export type NewMessageResult = 'outlook' | 'web' | 'web-clipboard';

const WEB_URL_LIMIT = 1900;

/**
 * Opens a new Outlook message with the subject, recipients and body filled in. In Outlook this is
 * `displayNewMessageForm`; from Word (no mailbox object) it opens Outlook on the web, with the body on the clipboard when it is
 * too long for a link.
 */
export async function displayNewMessage(m: NewMessage): Promise<NewMessageResult> {
  const mailbox = window.Office?.context?.mailbox as unknown as { displayNewMessageForm?(p: unknown): void } | undefined;
  if (mailbox && typeof mailbox.displayNewMessageForm === 'function') {
    mailbox.displayNewMessageForm({ toRecipients: m.to ?? [], subject: m.subject ?? '', htmlBody: m.htmlBody });
    return 'outlook';
  }
  // The dev harness has no real Outlook behind Word: it records the draft instead of opening a web page.
  const harness = (window.Office as unknown as { __harnessNewMessage?(m: NewMessage): void } | undefined)?.__harnessNewMessage;
  if (harness) { harness(m); return 'outlook'; }
  const q = (v: string) => encodeURIComponent(v);
  const base = `https://outlook.office.com/mail/deeplink/compose?${m.to?.length ? `to=${q(m.to.join(';'))}&` : ''}subject=${q(m.subject ?? '')}`;
  const full = `${base}&body=${q(m.textBody)}`;
  if (full.length <= WEB_URL_LIMIT) {
    openInBrowser(full);
    return 'web';
  }
  try { await navigator.clipboard.writeText(m.textBody); } catch { /* the caller tells the user to copy it manually */ }
  openInBrowser(base);
  return 'web-clipboard';
}
