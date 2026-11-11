'use client';
/** Outlook (read mode) item access for the Outlook task pane: real Office.js or the harness fake. */
import { ADDIN_EMAIL_MAX_CHARS, ADDIN_MAX_ATTACHMENT_BYTES, type AddinEmailInput } from '@edura/shared';
import { officeAsync, supports } from './office';

export interface OutlookAttachmentInfo { id: string; name: string; size: number; contentType: string; isInline: boolean; kind: string; tooLarge: boolean }

export interface OutlookEmail {
  email: AddinEmailInput;
  /** true when the body was cut to the 50k-character cap. */
  truncated: boolean;
  attachments: OutlookAttachmentInfo[];
  /** Mailbox 1.8: attachment content can be read. */
  canReadAttachments: boolean;
}

const addr = (a: { displayName?: string; emailAddress?: string } | null | undefined): string => {
  if (!a) return '';
  const name = (a.displayName ?? '').trim();
  const email = (a.emailAddress ?? '').trim();
  return name && email && name !== email ? `${name} <${email}>` : name || email;
};

export function outlookItem(): Office.MessageRead | null {
  const item = window.Office?.context?.mailbox?.item as Office.MessageRead | undefined;
  return item ?? null;
}

export async function readOutlookEmail(): Promise<OutlookEmail | null> {
  const item = outlookItem();
  if (!item) return null;
  const raw = await officeAsync<string>((cb) => item.body.getAsync(window.Office!.CoercionType.Text, cb));
  const truncated = raw.length > ADDIN_EMAIL_MAX_CHARS;
  const date = item.dateTimeCreated instanceof Date ? item.dateTimeCreated.toISOString() : item.dateTimeCreated ? String(item.dateTimeCreated) : null;
  return {
    email: {
      subject: item.subject ?? '',
      from: addr(item.from ?? item.sender),
      to: (item.to ?? []).map(addr).filter(Boolean),
      cc: (item.cc ?? []).map(addr).filter(Boolean),
      date,
      body: truncated ? raw.slice(0, ADDIN_EMAIL_MAX_CHARS) + '\n\n[Truncated: the message was longer than the add-in reads.]' : raw,
    },
    truncated,
    attachments: (item.attachments ?? []).map((a) => ({
      id: a.id, name: a.name, size: a.size, contentType: a.contentType, isInline: a.isInline, kind: String(a.attachmentType ?? 'file'),
      tooLarge: a.size > ADDIN_MAX_ATTACHMENT_BYTES,
    })),
    canReadAttachments: supports('Mailbox', '1.8') && typeof item.getAttachmentContentAsync === 'function',
  };
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Attachment content as a File (Mailbox 1.8). Cloud attachments (links) cannot be fetched. */
export async function readOutlookAttachment(a: OutlookAttachmentInfo): Promise<File> {
  const item = outlookItem();
  if (!item) throw new Error('No email is open');
  const content = await officeAsync<Office.AttachmentContent>((cb) => item.getAttachmentContentAsync(a.id, cb));
  const fmt = String(content.format).toLowerCase();
  if (fmt === 'base64') return new File([new Uint8Array(base64ToBytes(content.content))], a.name, { type: a.contentType || 'application/octet-stream' });
  if (fmt === 'eml' || fmt === 'icalendar') {
    const name = /\.(eml|ics)$/i.test(a.name) ? a.name : `${a.name}.${fmt === 'eml' ? 'eml' : 'ics'}`;
    return new File([content.content], name, { type: fmt === 'eml' ? 'message/rfc822' : 'text/calendar' });
  }
  throw new Error(`${a.name} is a link to a cloud file and cannot be saved from Outlook`);
}

/** Open Outlook's reply form with the HTML body. */
export function displayOutlookReply(html: string): void {
  const item = outlookItem();
  if (!item) throw new Error('No email is open');
  item.displayReplyForm(html);
}
