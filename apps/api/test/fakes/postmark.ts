// Postmark-style inbound sender (builds the inbound JSON) and a fake Postmark outbound API (POST /email).
import { randomBytes } from 'node:crypto';
import { sendJson, startFake, type FakeServer } from './http.js';

export interface InboundEmailInput {
  from: string;
  fromName?: string;
  to?: string;
  subject: string;
  text: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  headers?: Array<{ Name: string; Value: string }>;
  attachments?: Array<{ name: string; content: string | Buffer; contentType?: string }>;
}

/** The JSON body Postmark posts to an inbound webhook. */
export function postmarkInbound(m: InboundEmailInput): { body: Record<string, unknown>; messageId: string } {
  const messageId = m.messageId ?? `<${randomBytes(8).toString('hex')}@mail.client.example.com>`;
  const headers = [
    { Name: 'Message-ID', Value: messageId },
    ...(m.inReplyTo ? [{ Name: 'In-Reply-To', Value: m.inReplyTo }] : []),
    ...(m.references?.length ? [{ Name: 'References', Value: m.references.join(' ') }] : []),
    ...(m.headers ?? []),
  ];
  return {
    messageId,
    body: {
      FromName: m.fromName ?? '', From: m.from, FromFull: { Email: m.from, Name: m.fromName ?? '', MailboxHash: '' },
      To: m.to ?? 'intake@inbound.example.com', Cc: '', Subject: m.subject, MessageID: randomBytes(8).toString('hex'),
      Date: new Date().toUTCString(), TextBody: m.text, HtmlBody: `<p>${m.text}</p>`, StrippedTextReply: '',
      Headers: headers,
      Attachments: (m.attachments ?? []).map((a) => {
        const buf = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content);
        return { Name: a.name, Content: buf.toString('base64'), ContentType: a.contentType ?? 'text/plain', ContentLength: buf.length };
      }),
    },
  };
}

export const basicAuth = (secret: string): string => `Basic ${Buffer.from(`postmark:${secret}`).toString('base64')}`;

export interface FakePostmark extends FakeServer {
  sent: Array<Record<string, unknown>>;
}

/** Fake Postmark outbound API (POST /email with X-Postmark-Server-Token). */
export async function startFakePostmark(serverToken: string): Promise<FakePostmark> {
  const sent: Array<Record<string, unknown>> = [];
  const srv = await startFake((req, res) => {
    if (req.url.pathname !== '/email' || req.method !== 'POST') return sendJson(res, 404, { ErrorCode: 404, Message: 'not found' });
    if (req.headers['x-postmark-server-token'] !== serverToken) return sendJson(res, 401, { ErrorCode: 10, Message: 'Bad or missing Server API token.' });
    const body = req.json();
    sent.push(body);
    return sendJson(res, 200, { To: body.To, SubmittedAt: new Date().toISOString(), MessageID: randomBytes(8).toString('hex'), ErrorCode: 0, Message: 'OK' });
  });
  return { ...srv, sent };
}
