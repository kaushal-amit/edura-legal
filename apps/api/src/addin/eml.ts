import type { AddinEmailInput } from '@edura/shared';

/** Header values: no CR/LF (header injection), RFC 2047 encoded when not plain ASCII. */
export function emlHeader(value: string): string {
  const flat = value.replace(/[\r\n]+/g, ' ').trim();
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(flat) ? flat : `=?UTF-8?B?${Buffer.from(flat, 'utf8').toString('base64')}?=`;
}

function rfc2822Date(raw: string | null | undefined): string {
  const d = raw ? new Date(raw) : new Date();
  return (Number.isNaN(d.getTime()) ? new Date() : d).toUTCString().replace('GMT', '+0000');
}

/** A minimal RFC 822 message (text/plain, UTF-8) that the ingestion parser (mailparser) reads back. */
export function buildAddinEml(e: AddinEmailInput): Buffer {
  const lines = [
    `From: ${emlHeader(e.from || 'unknown')}`,
    e.to.length ? `To: ${emlHeader(e.to.join(', '))}` : '',
    e.cc.length ? `Cc: ${emlHeader(e.cc.join(', '))}` : '',
    `Subject: ${emlHeader(e.subject || '(no subject)')}`,
    `Date: ${rfc2822Date(e.date)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    'X-Edura-Source: outlook-addin',
  ].filter(Boolean);
  const body = e.body.replace(/\r?\n/g, '\r\n');
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n${body}\r\n`, 'utf8');
}

/** File name for a saved email: the subject, made safe, ending in .eml. */
export function emlFileName(subject: string): string {
  const base = subject.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `${base || 'Email'}.eml`;
}
