// Phase 4 — Channels and DMS: provider clients and pure helpers shared by the API and the worker.
// Owned by agent X (docs/05-phase4-contracts.md). No LLM calls live here: Slack answers go through runAssistTurn.
//
// Every provider is reached through a base URL read from the environment at call time, so tests point them at
// local fake servers (apps/api/test/fakes/**):
//   SLACK_API_BASE          default https://slack.com/api
//   GOOGLE_OAUTH_AUTH_URL   default https://accounts.google.com/o/oauth2/v2/auth
//   GOOGLE_OAUTH_TOKEN_URL  default https://oauth2.googleapis.com/token
//   GOOGLE_DRIVE_API_BASE   default https://www.googleapis.com
//   MS_LOGIN_BASE           default https://login.microsoftonline.com
//   MS_GRAPH_BASE           default https://graph.microsoft.com/v1.0
//   POSTMARK_API_BASE       default https://api.postmarkapp.com
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { and, decryptBytes, encryptBytes, eq, getDb, outboundMessages, sql } from '@edura/db';
import { enqueueChannels } from '@edura/queue';
import { workspaceDataKey } from '@edura/retrieval';
import {
  CHANNEL_EMAIL_MAX_BODY_CHARS, MAX_FILE_BYTES, SUPPORTED_EXTENSIONS,
  type ChannelEmailTransportName, type Citation, type DmsFolderDTO, type DmsProviderName, type DmsSearchResultDTO,
} from '@edura/shared';
import { assertSafeConnectorUrl } from '../connectors/ssrf.js';
import { channelsSmtpTransport, emailTransportStatus, smtpConfigFromEnv } from '../email-p8.js'; // Phase 8 — M

const env = (k: string): string => (process.env[k] ?? '').trim();
const trimSlash = (u: string): string => u.replace(/\/+$/, '');
const TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;

// ═════════════════════════════════════ secrets ═════════════════════════════════════

/** Encrypts a secret (bot token, signing secret, OAuth token bundle) with the workspace data key. Base64 text. */
export async function encryptChannelSecret(workspaceId: string, value: string): Promise<string> {
  return encryptBytes(await workspaceDataKey(workspaceId), Buffer.from(value, 'utf8')).toString('base64');
}

export async function decryptChannelSecret(workspaceId: string, stored: string): Promise<string> {
  return decryptBytes(await workspaceDataKey(workspaceId), Buffer.from(stored, 'base64')).toString('utf8');
}

export const channelsSha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Constant-time comparison of two strings (false when lengths differ). */
export function channelsSafeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  if (x.length !== y.length) {
    timingSafeEqual(x, x); // keep the timing similar
    return false;
  }
  return timingSafeEqual(x, y);
}

export function newChannelSecret(): string {
  return randomBytes(24).toString('base64url');
}

export function newChannelToken(): string {
  return randomBytes(16).toString('hex');
}

// ═════════════════════════════════════ email: parsing ═════════════════════════════════════

/** Postmark inbound webhook JSON (only the fields Edura reads; everything else passes through). */
export const ChannelsPostmarkInboundSchema = z.object({
  From: z.string().max(1000).default(''),
  FromName: z.string().max(500).optional(),
  FromFull: z.object({ Email: z.string().max(320).default(''), Name: z.string().max(500).optional() }).partial().passthrough().optional(),
  To: z.string().max(5000).default(''),
  Cc: z.string().max(5000).optional(),
  Subject: z.string().max(2000).default(''),
  MessageID: z.string().max(1000).optional(),
  TextBody: z.string().optional(),
  HtmlBody: z.string().optional(),
  StrippedTextReply: z.string().optional(),
  Date: z.string().max(200).optional(),
  Headers: z.array(z.object({ Name: z.string().max(200), Value: z.string().max(10_000) })).max(500).default([]),
  Attachments: z.array(z.object({
    Name: z.string().max(500).default('attachment'),
    Content: z.string().default(''),
    ContentType: z.string().max(200).default('application/octet-stream'),
    ContentLength: z.number().optional(),
    ContentID: z.string().optional(),
  })).max(100).default([]),
}).passthrough();
export type ChannelsPostmarkInbound = z.infer<typeof ChannelsPostmarkInboundSchema>;

export interface ChannelsInboundAttachment { name: string; contentType: string; content: Buffer }

export interface ChannelsInboundEmail {
  fromEmail: string;
  fromName: string;
  to: string;
  subject: string;
  /** Message-ID without angle brackets (lowercased), or '' when absent. */
  messageId: string;
  inReplyTo: string[];
  references: string[];
  /** The new text of the message (quoted reply stripped when possible). */
  text: string;
  attachments: ChannelsInboundAttachment[];
}

/** Parses `Name <a@b.c>` or a bare address. The email is lowercased. */
export function channelsParseAddress(raw: string): { email: string; name: string } {
  const first = raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)[0]?.trim() ?? '';
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(first);
  if (m) return { name: m[1]!.trim(), email: m[2]!.trim().toLowerCase() };
  return { name: '', email: first.replace(/^mailto:/i, '').trim().toLowerCase() };
}

/** Message ids in a Message-ID / In-Reply-To / References header, without angle brackets, lowercased. */
export function channelsMessageIds(header: string | null | undefined): string[] {
  if (!header) return [];
  const bracketed = [...header.matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]!);
  const ids = bracketed.length ? bracketed : header.split(/\s+/).filter((s) => s.includes('@'));
  return [...new Set(ids.map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(0, 50);
}

export function channelsHeader(headers: Array<{ Name: string; Value: string }>, name: string): string | null {
  const h = headers.find((x) => x.Name.toLowerCase() === name.toLowerCase());
  return h ? h.Value : null;
}

/** `[REQ-0042]` in a subject, or null. */
export function channelsReferenceTag(subject: string): string | null {
  const m = /\[(REQ-\d{1,8})\]/i.exec(subject);
  return m ? m[1]!.toUpperCase() : null;
}

/** Subject without reply/forward prefixes and the reference tag. */
export function channelsCleanSubject(subject: string): string {
  let s = subject.replace(/\[REQ-\d{1,8}\]/gi, ' ');
  for (let i = 0; i < 5; i++) s = s.replace(/^\s*(re|fw|fwd|aw|wg|sv)\s*(\[\d+\])?\s*:\s*/i, '');
  return s.replace(/\s+/g, ' ').trim();
}

export function channelsHtmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

/** Drops the quoted history of a reply: everything from "On … wrote:" or the first block of "> " lines. */
export function channelsStripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\s*On .{3,200}wrote:\s*$/i.test(l) || /^\s*-{2,}\s*Original Message\s*-{2,}/i.test(l) || /^\s*From:\s.+$/i.test(l) && i > 0 && lines[i - 1]!.trim() === '') break;
    if (/^\s*>/.test(l)) {
      // a quoted block: stop if the rest is mostly quoted
      const rest = lines.slice(i).filter((x) => x.trim());
      if (rest.filter((x) => /^\s*>/.test(x)).length >= rest.length * 0.6) break;
      continue;
    }
    out.push(l);
  }
  return out.join('\n').trim();
}

/** Normalizes a Postmark-style inbound payload. Attachments are decoded (base64). */
export function normalizeChannelsInboundEmail(p: ChannelsPostmarkInbound): ChannelsInboundEmail {
  const from = p.FromFull?.Email ? { email: p.FromFull.Email.trim().toLowerCase(), name: p.FromFull.Name ?? p.FromName ?? '' } : channelsParseAddress(p.From);
  const name = (from.name || p.FromName || '').trim();
  const messageId = channelsMessageIds(p.MessageID && p.MessageID.includes('@') ? `<${p.MessageID.replace(/[<>]/g, '')}>` : channelsHeader(p.Headers, 'Message-ID'))[0]
    ?? channelsMessageIds(channelsHeader(p.Headers, 'Message-ID'))[0] ?? (p.MessageID ? p.MessageID.trim().toLowerCase() : '');
  const inReplyTo = channelsMessageIds(channelsHeader(p.Headers, 'In-Reply-To'));
  const references = channelsMessageIds(channelsHeader(p.Headers, 'References'));
  const full = (p.TextBody && p.TextBody.trim()) ? p.TextBody : p.HtmlBody ? channelsHtmlToText(p.HtmlBody) : '';
  const stripped = p.StrippedTextReply && p.StrippedTextReply.trim() ? p.StrippedTextReply : (inReplyTo.length || references.length) ? channelsStripQuoted(full) : full;
  const text = (stripped.trim() || full.trim()).slice(0, CHANNEL_EMAIL_MAX_BODY_CHARS);
  const attachments: ChannelsInboundAttachment[] = p.Attachments
    .filter((a) => a.Content)
    .map((a) => ({ name: (a.Name || 'attachment').split(/[\\/]/).pop()!.slice(0, 200), contentType: a.ContentType, content: Buffer.from(a.Content, 'base64') }));
  return { fromEmail: from.email, fromName: name || from.email, to: p.To, subject: p.Subject, messageId, inReplyTo, references, text, attachments };
}

/** Credentials of an inbound webhook call: basic-auth password, or the X-Edura-Inbound-Secret header. */
export function channelsInboundSecret(headers: { authorization?: string | string[]; 'x-edura-inbound-secret'?: string | string[] }): string | null {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const header = one(headers['x-edura-inbound-secret']).trim();
  if (header) return header;
  const auth = one(headers.authorization);
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(auth);
  if (!m) return null;
  const decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
  const idx = decoded.indexOf(':');
  return idx >= 0 ? decoded.slice(idx + 1) : null;
}

// ═════════════════════════════════════ email: outbound transport ═════════════════════════════════════

export interface ChannelsEmailMessage {
  from: string;
  to: string;
  replyTo: string | null;
  subject: string;
  text: string;
  /** With angle brackets, e.g. `<edura.123@edura.local>`. */
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
}

export interface ChannelsEmailTransport {
  readonly name: ChannelEmailTransportName;
  /** `logged` means stored only (the log driver); `sent` means accepted by the provider. */
  send(msg: ChannelsEmailMessage): Promise<{ status: 'sent' | 'logged'; providerId: string | null }>;
}

/** Default driver: nothing leaves the server; the message stays in outbound_messages with status 'logged'. */
export const channelsLogTransport: ChannelsEmailTransport = {
  name: 'log',
  async send() { return { status: 'logged', providerId: null }; },
};

/** Postmark HTTP API driver (POST /email). */
export function channelsPostmarkTransport(opts: { serverToken: string; baseUrl?: string; messageStream?: string }): ChannelsEmailTransport {
  return {
    name: 'postmark',
    async send(msg) {
      const headers = [{ Name: 'Message-ID', Value: msg.messageId }];
      if (msg.inReplyTo) headers.push({ Name: 'In-Reply-To', Value: msg.inReplyTo });
      if (msg.references?.length) headers.push({ Name: 'References', Value: msg.references.join(' ') });
      const res = await fetch(`${trimSlash(opts.baseUrl ?? (env('POSTMARK_API_BASE') || 'https://api.postmarkapp.com'))}/email`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Postmark-Server-Token': opts.serverToken },
        body: JSON.stringify({
          From: msg.from, To: msg.to, ReplyTo: msg.replyTo ?? undefined, Subject: msg.subject, TextBody: msg.text,
          Headers: headers, MessageStream: opts.messageStream ?? (env('POSTMARK_MESSAGE_STREAM') || 'outbound'), TrackOpens: false,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await res.json().catch(() => ({})) as { ErrorCode?: number; Message?: string; MessageID?: string };
      if (!res.ok || (body.ErrorCode ?? 0) !== 0) throw new Error(`Postmark rejected the message (${res.status}${body.ErrorCode ? `, code ${body.ErrorCode}` : ''}): ${(body.Message ?? '').slice(0, 200)}`);
      return { status: 'sent', providerId: body.MessageID ?? null };
    },
  };
}

/** The configured transport: EMAIL_TRANSPORT=log (default) | postmark (needs POSTMARK_SERVER_TOKEN). */
export function channelsEmailTransport(): { transport: ChannelsEmailTransport; configured: boolean } {
  const name = (env('EMAIL_TRANSPORT') || 'log').toLowerCase();
  if (name === 'postmark') {
    const token = env('POSTMARK_SERVER_TOKEN');
    if (!token) return { transport: channelsLogTransport, configured: false };
    return { transport: channelsPostmarkTransport({ serverToken: token }), configured: true };
  }
  // Phase 8 — M: SMTP (nodemailer).
  if (name === 'smtp') {
    const cfg = smtpConfigFromEnv();
    return cfg ? { transport: channelsSmtpTransport(cfg), configured: true } : { transport: channelsLogTransport, configured: false };
  }
  return { transport: channelsLogTransport, configured: true };
}

export function channelsEmailTransportName(): ChannelEmailTransportName {
  return emailTransportStatus().transport; // Phase 8 — M: log | postmark | smtp (falls back to log when misconfigured)
}

export function channelsEmailFrom(): string {
  return env('EMAIL_FROM') || 'Edura Legal <no-reply@edura.local>';
}

/** The domain of Edura's own Message-IDs (EMAIL_MESSAGE_ID_DOMAIN, else the From domain, else edura.local). */
export function channelsMessageIdDomain(): string {
  const explicit = env('EMAIL_MESSAGE_ID_DOMAIN');
  if (explicit) return explicit;
  const from = channelsParseAddress(channelsEmailFrom()).email;
  return from.split('@')[1] || 'edura.local';
}

/** A stable Message-ID for an outbound row: `<edura.<id>@domain>`. */
export function channelsMessageId(outboundId: string): string {
  return `<edura.${outboundId}@${channelsMessageIdDomain()}>`;
}

/** Inbound address for an inbox: its configured address, else `<token>@INBOUND_EMAIL_DOMAIN`, else null. */
export function channelsInboxAddress(inbox: { token: string; metadata: unknown }): string | null {
  const m = (inbox.metadata ?? {}) as { address?: string | null };
  if (m.address) return m.address;
  const domain = env('INBOUND_EMAIL_DOMAIN');
  return domain ? `${inbox.token}@${domain}` : null;
}

export function channelsNewOutboundId(): string {
  return randomUUID();
}

// ═════════════════════════════════════ Slack ═════════════════════════════════════

export const SLACK_SIGNATURE_WINDOW_SECONDS = 300;

export function slackSignature(signingSecret: string, timestamp: string, rawBody: Buffer | string): string {
  const h = createHmac('sha256', signingSecret);
  h.update(`v0:${timestamp}:`);
  h.update(rawBody);
  return `v0=${h.digest('hex')}`;
}

/** Slack request signing (v0): HMAC-SHA256 over `v0:<ts>:<raw body>`, within 5 minutes, compared in constant time. */
export function verifySlackSignature(a: {
  signingSecret: string; timestamp: string | undefined; signature: string | undefined; rawBody: Buffer | undefined; now?: number;
}): { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'mismatch' } {
  if (!a.timestamp || !a.signature || !a.rawBody) return { ok: false, reason: 'missing' };
  if (!/^\d{1,12}$/.test(a.timestamp)) return { ok: false, reason: 'missing' };
  const now = Math.floor((a.now ?? Date.now()) / 1000);
  if (Math.abs(now - Number(a.timestamp)) > SLACK_SIGNATURE_WINDOW_SECONDS) return { ok: false, reason: 'stale' };
  const expected = slackSignature(a.signingSecret, a.timestamp, a.rawBody);
  return channelsSafeEqual(expected, a.signature) ? { ok: true } : { ok: false, reason: 'mismatch' };
}

export class SlackApiError extends Error {
  constructor(readonly method: string, readonly code: string) {
    super(`Slack ${method} failed: ${code}`);
    this.name = 'SlackApiError';
  }
}

/** Minimal Slack Web API client (auth.test, chat.postMessage, users.info). */
export class SlackWebClient {
  private readonly base: string;
  constructor(private readonly botToken: string, baseUrl?: string) {
    this.base = trimSlash(baseUrl ?? (env('SLACK_API_BASE') || 'https://slack.com/api'));
  }

  private async call<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${this.base}/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.botToken}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = await res.json().catch(() => ({ ok: false, error: `http_${res.status}` })) as { ok?: boolean; error?: string };
    if (!json.ok) throw new SlackApiError(method, json.error ?? `http_${res.status}`);
    return json as T;
  }

  authTest(): Promise<{ team_id: string; team: string; user_id: string; bot_id?: string }> {
    return this.call('auth.test', {});
  }

  postMessage(a: { channel: string; text: string; threadTs?: string | null }): Promise<{ ts: string; channel: string }> {
    return this.call('chat.postMessage', { channel: a.channel, text: a.text, thread_ts: a.threadTs ?? undefined, unfurl_links: false, unfurl_media: false });
  }

  async userInfo(user: string): Promise<{ name: string; email: string | null } | null> {
    try {
      const r = await this.call<{ user?: { real_name?: string; name?: string; profile?: { real_name?: string; display_name?: string; email?: string } } }>('users.info', { user });
      const u = r.user;
      if (!u) return null;
      return { name: u.profile?.real_name || u.real_name || u.profile?.display_name || u.name || user, email: u.profile?.email?.toLowerCase() ?? null };
    } catch {
      return null; // users:read is optional
    }
  }
}

/** Removes `<@U123>` mentions and Slack link markup from an app_mention text. */
export function slackMentionText(text: string): string {
  return text
    .replace(/<@[A-Z0-9]+(\|[^>]*)?>/g, ' ')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** "request: …" (or "intake: …") at the start of a mention creates an Intake request. Returns the request text or null. */
export function slackIntakeRequestText(text: string): string | null {
  const m = /^\s*(request|intake)\s*:\s*([\s\S]+)$/i.exec(text);
  const body = m?.[2]?.trim();
  return body ? body : null;
}

const slackEscape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface SlackCitationLink { index: number; label: string; url: string }

/** Link for each citation: sources open their URL; Vault passages open the Edura thread. */
export function slackCitationLinks(citations: Citation[], threadUrl: string): SlackCitationLink[] {
  return citations.map((c) => c.target.kind === 'source'
    ? { index: c.index, label: c.target.title || c.target.url, url: c.target.url }
    : { index: c.index, label: c.target.fileName + (c.target.page ? `, p. ${c.target.page}` : ''), url: threadUrl });
}

/**
 * Converts an Assist answer (markdown with [[c:n]] markers) to Slack mrkdwn: markers become numbered links,
 * a Sources list follows, and a link opens the full thread in Edura. Capped to fit one Slack message.
 */
export function assistAnswerToSlack(content: string, citations: Citation[], threadUrl: string, maxChars = 3800): string {
  const links = slackCitationLinks(citations, threadUrl);
  const byIndex = new Map(links.map((l) => [l.index, l]));
  const tokens: string[] = [];
  const hold = (s: string) => `\u0000${tokens.push(s) - 1}\u0000`;
  let text = content.replace(/\r\n/g, '\n');
  text = text.replace(/\[\[c:(\d+)\]\]/g, (_m, n: string) => {
    const l = byIndex.get(Number(n));
    return l && /^https?:\/\//.test(l.url) ? hold(`<${l.url}|[${n}]>`) : '';
  });
  text = text.replace(/\[([^\]\n]{1,300})\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => hold(`<${url}|${slackEscape(label).replace(/\|/g, '/')}>`));
  text = slackEscape(text)
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/__([^_\n]+)__/g, '*$1*')
    .replace(/^\s*[-*]\s+/gm, '• ');
  // eslint-disable-next-line no-control-regex
  text = text.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => tokens[Number(i)] ?? '');
  const sources = links.filter((l) => /^https?:\/\//.test(l.url))
    .map((l) => `[${l.index}] <${l.url}|${slackEscape(l.label).replace(/\|/g, '/').slice(0, 150)}>`);
  const footer = [
    sources.length ? `*Sources*\n${sources.join('\n')}` : '',
    `<${threadUrl}|Open in Edura> · AI-generated; check the sources before relying on it.`,
  ].filter(Boolean).join('\n\n');
  const room = Math.max(200, maxChars - footer.length - 4);
  const body = text.length > room ? `${text.slice(0, room - 1).replace(/<[^>]*$/, '')}…` : text;
  return `${body.trim()}\n\n${footer}`;
}

/**
 * Chat channel adapter. Slack implements it today; a Microsoft Teams adapter (Bot Framework / Teams SDK with an
 * Azure Bot registration and a messaging endpoint) can implement the same contract later.
 */
export interface ChannelsChatAdapter {
  readonly kind: 'slack' | 'teams';
  reply(target: { channel: string; threadTs: string | null }, text: string): Promise<{ id: string }>;
}

export function slackChatAdapter(client: SlackWebClient): ChannelsChatAdapter {
  return {
    kind: 'slack',
    async reply(target, text) {
      const r = await client.postMessage({ channel: target.channel, text, threadTs: target.threadTs });
      return { id: r.ts };
    },
  };
}

// ═════════════════════════════════════ DMS: OAuth ═════════════════════════════════════

export interface DmsOAuthConfig {
  provider: DmsProviderName;
  configured: boolean;
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
}

export const DMS_SCOPES: Record<DmsProviderName, string[]> = {
  google_drive: ['https://www.googleapis.com/auth/drive.readonly'],
  sharepoint: ['offline_access', 'User.Read', 'Files.Read.All', 'Sites.Read.All'],
};

export function dmsOAuthConfig(provider: DmsProviderName): DmsOAuthConfig {
  if (provider === 'google_drive') {
    const clientId = env('GOOGLE_CLIENT_ID');
    const clientSecret = env('GOOGLE_CLIENT_SECRET');
    return {
      provider, configured: !!(clientId && clientSecret), clientId, clientSecret,
      authUrl: env('GOOGLE_OAUTH_AUTH_URL') || 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: env('GOOGLE_OAUTH_TOKEN_URL') || 'https://oauth2.googleapis.com/token',
      scopes: DMS_SCOPES.google_drive,
    };
  }
  const clientId = env('MS_CLIENT_ID');
  const clientSecret = env('MS_CLIENT_SECRET');
  const tenant = env('MS_TENANT') || 'common';
  const login = trimSlash(env('MS_LOGIN_BASE') || 'https://login.microsoftonline.com');
  return {
    provider, configured: !!(clientId && clientSecret), clientId, clientSecret,
    authUrl: `${login}/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
    tokenUrl: `${login}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    scopes: DMS_SCOPES.sharepoint,
  };
}

function stateKey(): string {
  const k = env('OAUTH_STATE_SECRET') || env('SESSION_SECRET') || env('MASTER_KEY_HEX');
  if (!k) throw new Error('OAUTH_STATE_SECRET or SESSION_SECRET must be set');
  return k;
}

export interface DmsOAuthState { w: string; u: string; p: DmsProviderName; n: string; exp: number }

export const DMS_OAUTH_STATE_TTL_SECONDS = 600;

/** A signed, short-lived OAuth `state`: base64url(JSON).hmac. */
export function signDmsOAuthState(a: { workspaceId: string; userId: string; provider: DmsProviderName; now?: number }): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64url');
  const payload: DmsOAuthState = { w: a.workspaceId, u: a.userId, p: a.provider, n: nonce, exp: Math.floor((a.now ?? Date.now()) / 1000) + DMS_OAUTH_STATE_TTL_SECONDS };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', stateKey()).update(`dms-state:${body}`).digest('base64url');
  return { state: `${body}.${sig}`, nonce };
}

export function verifyDmsOAuthState(state: string, now?: number): DmsOAuthState | null {
  if (typeof state !== 'string' || state.length > 2000) return null;
  const [body, sig] = state.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', stateKey()).update(`dms-state:${body}`).digest('base64url');
  if (!channelsSafeEqual(expected, sig)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as DmsOAuthState;
    if (typeof p.exp !== 'number' || p.exp < Math.floor((now ?? Date.now()) / 1000)) return null;
    if (p.p !== 'google_drive' && p.p !== 'sharepoint') return null;
    return p;
  } catch {
    return null;
  }
}

/** PKCE verifier derived from the state nonce (nothing to store between start and callback). */
export function dmsPkceVerifier(nonce: string): string {
  return createHmac('sha256', stateKey()).update(`dms-pkce:${nonce}`).digest('base64url');
}

export function dmsPkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function dmsAuthorizeUrl(cfg: DmsOAuthConfig, a: { state: string; nonce: string; redirectUri: string }): string {
  const u = new URL(cfg.authUrl);
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', a.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', cfg.scopes.join(' '));
  u.searchParams.set('state', a.state);
  u.searchParams.set('code_challenge', dmsPkceChallenge(dmsPkceVerifier(a.nonce)));
  u.searchParams.set('code_challenge_method', 'S256');
  if (cfg.provider === 'google_drive') {
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('include_granted_scopes', 'true');
  } else {
    u.searchParams.set('response_mode', 'query');
  }
  return u.toString();
}

export interface DmsTokens { accessToken: string; refreshToken: string | null; expiresAt: number; scope: string }

export class DmsAuthError extends Error {
  constructor(message: string, readonly reconnect: boolean) {
    super(message);
    this.name = 'DmsAuthError';
  }
}

async function tokenRequest(cfg: DmsOAuthConfig, form: Record<string, string>): Promise<DmsTokens> {
  const res = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...form }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const j = await res.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
  if (!res.ok || !j.access_token) {
    const code = j.error ?? `http_${res.status}`;
    throw new DmsAuthError(`The provider rejected the token request (${code})`, code === 'invalid_grant' || res.status === 400 || res.status === 401);
  }
  return {
    accessToken: j.access_token, refreshToken: j.refresh_token ?? form.refresh_token ?? null,
    expiresAt: Date.now() + Math.max(60, Number(j.expires_in ?? 3600)) * 1000, scope: j.scope ?? cfg.scopes.join(' '),
  };
}

export function exchangeDmsCode(cfg: DmsOAuthConfig, a: { code: string; nonce: string; redirectUri: string }): Promise<DmsTokens> {
  return tokenRequest(cfg, {
    grant_type: 'authorization_code', code: a.code, redirect_uri: a.redirectUri, code_verifier: dmsPkceVerifier(a.nonce),
    ...(cfg.provider === 'sharepoint' ? { scope: cfg.scopes.join(' ') } : {}),
  });
}

export function refreshDmsTokens(cfg: DmsOAuthConfig, refreshToken: string): Promise<DmsTokens> {
  return tokenRequest(cfg, {
    grant_type: 'refresh_token', refresh_token: refreshToken, ...(cfg.provider === 'sharepoint' ? { scope: cfg.scopes.join(' ') } : {}),
  });
}

export async function encryptDmsTokens(workspaceId: string, t: DmsTokens): Promise<string> {
  return encryptChannelSecret(workspaceId, JSON.stringify(t));
}

export async function decryptDmsTokens(workspaceId: string, stored: string): Promise<DmsTokens> {
  return JSON.parse(await decryptChannelSecret(workspaceId, stored)) as DmsTokens;
}

/**
 * Access tokens for a connection: refreshes when expired (or on a 401) and persists the new bundle through `save`.
 */
export class DmsTokenSource {
  private tokens: DmsTokens | null = null;
  constructor(private readonly a: {
    provider: DmsProviderName; workspaceId: string; tokensEnc: string; save: (enc: string) => Promise<void>;
  }) {}

  private async load(): Promise<DmsTokens> {
    return (this.tokens ??= await decryptDmsTokens(this.a.workspaceId, this.a.tokensEnc));
  }

  async accessToken(): Promise<string> {
    const t = await this.load();
    if (t.expiresAt - 60_000 > Date.now()) return t.accessToken;
    return (await this.refresh()).accessToken;
  }

  async refresh(): Promise<DmsTokens> {
    const t = await this.load();
    if (!t.refreshToken) throw new DmsAuthError('The connection has expired. Reconnect it in Settings → Integrations.', true);
    const cfg = dmsOAuthConfig(this.a.provider);
    if (!cfg.configured) throw new DmsAuthError(`${this.a.provider === 'google_drive' ? 'Google' : 'Microsoft'} OAuth is not configured on this server`, false);
    const fresh = await refreshDmsTokens(cfg, t.refreshToken);
    this.tokens = fresh;
    await this.a.save(await encryptDmsTokens(this.a.workspaceId, fresh));
    return fresh;
  }
}

// ═════════════════════════════════════ DMS: remote clients ═════════════════════════════════════

export class DmsProviderError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'DmsProviderError';
  }
}

/** The stored cursor is no longer valid (Graph 410, Drive 404 on a page token): run a full resync. */
export class DmsCursorExpiredError extends Error {
  constructor() {
    super('The sync cursor expired; a full resync is needed');
    this.name = 'DmsCursorExpiredError';
  }
}

/** One remote file in scope of a synced folder. `path` is relative to the synced folder ("/Sub/a.docx"). */
export interface DmsRemoteFile {
  id: string;
  name: string;
  path: string;
  mimeType: string;
  /** Changes when the content changes (Drive md5/version, Graph cTag). */
  etag: string;
  size: number | null;
  webUrl: string;
  /** Opaque data the client needs to download it (drive id, export type). */
  ref: Record<string, string>;
}

export interface DmsSyncPage {
  /** True when `files` is the complete content of the folder (initial or reset sync). */
  full: boolean;
  files: DmsRemoteFile[];
  /** Files removed, trashed or moved out of scope (incremental only). Unknown ids are ignored by the caller. */
  removedIds: string[];
  /** Folder paths whose contents left scope (incremental only). */
  removedFolderPaths: string[];
  cursor: string;
  /** Folder id → relative path ('' for the synced folder), persisted between runs. */
  folders: Record<string, string>;
}

export interface DmsRemoteClient {
  readonly provider: DmsProviderName;
  account(): Promise<{ email: string }>;
  listFolders(parentId?: string, parentPath?: string): Promise<DmsFolderDTO[]>;
  /** Changes since `cursor` (or the full listing when null). Throws DmsCursorExpiredError when the cursor is stale. */
  sync(folderId: string, cursor: string | null, folders: Record<string, string>): Promise<DmsSyncPage>;
  download(file: DmsRemoteFile): Promise<{ name: string; mimeType: string; buffer: Buffer }>;
}

/** Limits per sync run. */
export const DMS_MAX_FILES_PER_RUN = 2000;
export const DMS_MAX_DEPTH = 8;

export type DmsFetcher = (url: string, init?: RequestInit & { raw?: boolean }) => Promise<Response>;

/** Bearer-authenticated fetch that refreshes once on a 401. Shared with live-sync.ts (agent L). */
export function dmsAuthedFetcher(tokens: Pick<DmsTokenSource, 'accessToken' | 'refresh'>): DmsFetcher {
  return async (url, init = {}) => {
    const { raw, ...rest } = init;
    const go = async (token: string) => fetch(url, {
      ...rest, headers: { Accept: 'application/json', ...((rest.headers as Record<string, string> | undefined) ?? {}), Authorization: `Bearer ${token}` },
      signal: rest.signal ?? AbortSignal.timeout(raw ? DOWNLOAD_TIMEOUT_MS : TIMEOUT_MS),
    });
    let res = await go(await tokens.accessToken());
    if (res.status === 401) res = await go((await tokens.refresh()).accessToken);
    if (res.status === 401) throw new DmsAuthError('The provider no longer accepts this connection. Reconnect it in Settings → Integrations.', true);
    return res;
  };
}

export async function dmsJsonOrThrow<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new DmsProviderError(`${what} failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ''}`, res.status);
  }
  return res.json() as Promise<T>;
}

export async function dmsBufferCapped(res: Response, what: string): Promise<Buffer> {
  if (!res.ok) throw new DmsProviderError(`${what} failed (${res.status})`, res.status);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_FILE_BYTES) throw new DmsProviderError(`${what}: the file is larger than the upload limit`, 413);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_FILE_BYTES) throw new DmsProviderError(`${what}: the file is larger than the upload limit`, 413);
  return buf;
}

const joinPath = (parent: string, name: string): string => `${parent}/${name.replace(/[\\/]/g, '_')}`;

// ─────────── Google Drive v3 ───────────

const GOOGLE_EXPORTS: Record<string, { mime: string; ext: string }> = {
  'application/vnd.google-apps.document': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' },
  'application/vnd.google-apps.spreadsheet': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
  'application/vnd.google-apps.presentation': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx' },
};
const DRIVE_FOLDER = 'application/vnd.google-apps.folder';
const DRIVE_FILE_FIELDS = 'id,name,mimeType,parents,trashed,md5Checksum,version,modifiedTime,size,webViewLink';

interface DriveFile { id: string; name: string; mimeType: string; parents?: string[]; trashed?: boolean; md5Checksum?: string; version?: string; modifiedTime?: string; size?: string; webViewLink?: string }

export class GoogleDriveClient implements DmsRemoteClient {
  readonly provider = 'google_drive' as const;
  private readonly base: string;
  private readonly f: DmsFetcher;
  constructor(tokens: Pick<DmsTokenSource, 'accessToken' | 'refresh'>, baseUrl?: string) {
    this.base = trimSlash(baseUrl ?? (env('GOOGLE_DRIVE_API_BASE') || 'https://www.googleapis.com'));
    this.f = dmsAuthedFetcher(tokens);
  }

  private url(path: string, q: Record<string, string> = {}): string {
    const u = new URL(`${this.base}/drive/v3${path}`);
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    return u.toString();
  }

  async account(): Promise<{ email: string }> {
    const r = await dmsJsonOrThrow<{ user?: { emailAddress?: string } }>(await this.f(this.url('/about', { fields: 'user(emailAddress,displayName)' })), 'Drive about');
    return { email: (r.user?.emailAddress ?? '').toLowerCase() };
  }

  private async children(folderId: string, foldersOnly: boolean): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken: string | undefined;
    const safeId = folderId.replace(/'/g, "\\'");
    do {
      const q: Record<string, string> = {
        q: `'${safeId}' in parents and trashed = false${foldersOnly ? ` and mimeType = '${DRIVE_FOLDER}'` : ''}`,
        fields: `nextPageToken,files(${DRIVE_FILE_FIELDS})`, pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
      };
      if (pageToken) q.pageToken = pageToken;
      const r = await dmsJsonOrThrow<{ files?: DriveFile[]; nextPageToken?: string }>(await this.f(this.url('/files', q)), 'Drive files.list');
      out.push(...(r.files ?? []));
      pageToken = r.nextPageToken;
    } while (pageToken && out.length < DMS_MAX_FILES_PER_RUN * 2);
    return out;
  }

  async listFolders(parentId?: string, parentPath = ''): Promise<DmsFolderDTO[]> {
    const rows = await this.children(parentId || 'root', true);
    return rows.map((r) => ({ id: r.id, name: r.name, path: joinPath(parentPath, r.name), webUrl: r.webViewLink ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private toRemote(f: DriveFile, path: string): DmsRemoteFile | null {
    if (f.mimeType === DRIVE_FOLDER) return null;
    const exp = GOOGLE_EXPORTS[f.mimeType];
    if (f.mimeType.startsWith('application/vnd.google-apps.') && !exp) return null; // forms, maps, shortcuts…
    const name = exp && !f.name.toLowerCase().endsWith(`.${exp.ext}`) ? `${f.name}.${exp.ext}` : f.name;
    return {
      id: f.id, name, path: joinPath(path, name), mimeType: exp?.mime ?? f.mimeType,
      etag: f.md5Checksum || (f.version ? `v${f.version}` : '') || f.modifiedTime || '',
      size: f.size ? Number(f.size) : null, webUrl: f.webViewLink ?? '',
      ref: exp ? { exportMime: exp.mime } : {},
    };
  }

  /** Recursive listing of a folder (breadth first, depth and size capped). */
  private async tree(folderId: string, basePath: string, folders: Record<string, string>, depth = 0): Promise<DmsRemoteFile[]> {
    folders[folderId] = basePath;
    const out: DmsRemoteFile[] = [];
    const kids = await this.children(folderId, false);
    for (const k of kids) {
      if (k.mimeType === DRIVE_FOLDER) {
        if (depth + 1 < DMS_MAX_DEPTH && out.length < DMS_MAX_FILES_PER_RUN) out.push(...await this.tree(k.id, joinPath(basePath, k.name), folders, depth + 1));
        continue;
      }
      const r = this.toRemote(k, basePath);
      if (r) out.push(r);
      if (out.length >= DMS_MAX_FILES_PER_RUN) break;
    }
    return out;
  }

  async sync(folderId: string, cursor: string | null, known: Record<string, string>): Promise<DmsSyncPage> {
    if (!cursor) {
      // Take the start token first so nothing changed during the listing is missed.
      const start = await dmsJsonOrThrow<{ startPageToken: string }>(await this.f(this.url('/changes/startPageToken', { supportsAllDrives: 'true' })), 'Drive changes.getStartPageToken');
      const folders: Record<string, string> = {};
      const files = await this.tree(folderId, '', folders);
      return { full: true, files, removedIds: [], removedFolderPaths: [], cursor: start.startPageToken, folders };
    }
    const folders = { ...known };
    if (folders[folderId] === undefined) folders[folderId] = '';
    const files: DmsRemoteFile[] = [];
    const removedIds: string[] = [];
    const removedFolderPaths: string[] = [];
    let pageToken: string | undefined = cursor;
    let next = cursor;
    let guard = 0;
    while (pageToken && guard++ < 200) {
      const res = await this.f(this.url('/changes', {
        pageToken, pageSize: '1000', includeRemoved: 'true', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${DRIVE_FILE_FIELDS}))`,
      }));
      if (res.status === 404 || res.status === 410) throw new DmsCursorExpiredError();
      const r = await dmsJsonOrThrow<{ changes?: Array<{ fileId: string; removed?: boolean; file?: DriveFile }>; nextPageToken?: string; newStartPageToken?: string }>(res, 'Drive changes.list');
      for (const c of r.changes ?? []) {
        const f = c.file;
        const isKnownFolder = folders[c.fileId] !== undefined && c.fileId !== folderId;
        if (c.removed || !f || f.trashed) {
          if (isKnownFolder) { removedFolderPaths.push(folders[c.fileId]!); delete folders[c.fileId]; }
          removedIds.push(c.fileId);
          continue;
        }
        const parentPath = (f.parents ?? []).map((p) => folders[p]).find((p) => p !== undefined);
        if (f.mimeType === DRIVE_FOLDER) {
          if (c.fileId === folderId) continue;
          if (parentPath === undefined) {
            if (isKnownFolder) { removedFolderPaths.push(folders[c.fileId]!); delete folders[c.fileId]; }
            continue;
          }
          const path = joinPath(parentPath, f.name);
          if (!isKnownFolder) files.push(...await this.tree(f.id, path, folders)); // moved or created inside scope
          else if (folders[c.fileId] !== path) { removedFolderPaths.push(folders[c.fileId]!); files.push(...await this.tree(f.id, path, folders)); }
          continue;
        }
        if (parentPath === undefined) { removedIds.push(c.fileId); continue; }
        const remote = this.toRemote(f, parentPath);
        if (remote) files.push(remote); else removedIds.push(c.fileId);
      }
      if (r.newStartPageToken) next = r.newStartPageToken;
      pageToken = r.nextPageToken;
    }
    return { full: false, files, removedIds, removedFolderPaths, cursor: next, folders };
  }

  // ─── Phase 5 (agent L): live search, single-file lookup, changes.watch channels ───

  /** Full-text search over the files the user can read (Drive `files.list` with `fullText contains`). */
  async search(query: string, limit = 25): Promise<DmsSearchResultDTO[]> {
    const q = query.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const r = await dmsJsonOrThrow<{ files?: DriveFile[] }>(await this.f(this.url('/files', {
      q: `fullText contains '${q}' and trashed = false and mimeType != '${DRIVE_FOLDER}'`,
      fields: `files(${DRIVE_FILE_FIELDS})`, pageSize: String(Math.min(50, Math.max(1, limit))),
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    })), 'Drive files.list (search)');
    return (r.files ?? []).slice(0, limit).map((f) => {
      const remote = this.toRemote(f, '');
      const size = f.size ? Number(f.size) : null;
      const why = dmsImportBlocker(remote?.name ?? f.name, remote ? size : null, !!remote);
      return {
        id: f.id, name: remote?.name ?? f.name, mimeType: remote?.mimeType ?? f.mimeType, webUrl: f.webViewLink ?? null,
        modifiedAt: f.modifiedTime ?? null, size, location: null, importable: !why, reason: why,
      };
    });
  }

  /** One file by id (null for folders and Google types that cannot be exported). */
  async file(id: string): Promise<DmsRemoteFile | null> {
    const res = await this.f(this.url(`/files/${encodeURIComponent(id)}`, { fields: DRIVE_FILE_FIELDS, supportsAllDrives: 'true' }));
    if (res.status === 404) return null;
    const f = await dmsJsonOrThrow<DriveFile>(res, 'Drive files.get');
    if (f.trashed) return null;
    return this.toRemote(f, '');
  }

  async startPageToken(): Promise<string> {
    const r = await dmsJsonOrThrow<{ startPageToken: string }>(await this.f(this.url('/changes/startPageToken', { supportsAllDrives: 'true' })), 'Drive changes.getStartPageToken');
    return r.startPageToken;
  }

  /** Opens a `changes.watch` web_hook channel (at most one week). */
  async watchChanges(a: { channelId: string; address: string; token: string; expiresAt: Date; pageToken: string }): Promise<{ resourceId: string; expiresAt: Date }> {
    const res = await this.f(this.url('/changes/watch', {
      pageToken: a.pageToken, supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', includeRemoved: 'true',
    }), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: a.channelId, type: 'web_hook', address: a.address, token: a.token, expiration: String(a.expiresAt.getTime()) }),
    });
    const r = await dmsJsonOrThrow<{ id?: string; resourceId?: string; expiration?: string }>(res, 'Drive changes.watch');
    if (!r.resourceId) throw new DmsProviderError('Drive changes.watch returned no resourceId', 502);
    const exp = Number(r.expiration);
    return { resourceId: r.resourceId, expiresAt: Number.isFinite(exp) && exp > 0 ? new Date(exp) : a.expiresAt };
  }

  /** Stops a channel (`channels.stop`). A channel that is already gone (404) counts as stopped. */
  async stopChannel(channelId: string, resourceId: string): Promise<void> {
    const res = await this.f(this.url('/channels/stop'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: channelId, resourceId }),
    });
    if (!res.ok && res.status !== 404) throw new DmsProviderError(`Drive channels.stop failed (${res.status})`, res.status);
  }

  async download(file: DmsRemoteFile): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
    const id = encodeURIComponent(file.id);
    const url = file.ref.exportMime
      ? this.url(`/files/${id}/export`, { mimeType: file.ref.exportMime })
      : this.url(`/files/${id}`, { alt: 'media', supportsAllDrives: 'true' });
    const buffer = await dmsBufferCapped(await this.f(url, { raw: true, headers: { Accept: '*/*' } }), file.ref.exportMime ? 'Drive files.export' : 'Drive download');
    return { name: file.name, mimeType: file.mimeType, buffer };
  }
}

// ─────────── Microsoft Graph (OneDrive / SharePoint) ───────────

interface GraphItem {
  id: string; name?: string; eTag?: string; cTag?: string; size?: number; webUrl?: string;
  file?: { mimeType?: string }; folder?: { childCount?: number }; deleted?: { state?: string }; root?: unknown;
  parentReference?: { id?: string; driveId?: string; path?: string };
}

/** Graph folder ids are stored as `<driveId>|<itemId>`. */
export function splitGraphFolderId(id: string): { driveId: string; itemId: string } | null {
  const [driveId, itemId] = id.split('|');
  return driveId && itemId ? { driveId, itemId } : null;
}

export class GraphDriveClient implements DmsRemoteClient {
  readonly provider = 'sharepoint' as const;
  private readonly base: string;
  private readonly f: DmsFetcher;
  constructor(tokens: Pick<DmsTokenSource, 'accessToken' | 'refresh'>, baseUrl?: string) {
    this.base = trimSlash(baseUrl ?? (env('MS_GRAPH_BASE') || 'https://graph.microsoft.com/v1.0'));
    this.f = dmsAuthedFetcher(tokens);
  }

  /** Only follow links on the configured Graph host (nextLink / deltaLink come from the provider). */
  private follow(link: string): string {
    const u = new URL(link);
    const b = new URL(this.base);
    if (u.origin !== b.origin) throw new DmsProviderError('Graph returned a link to an unexpected host', 502);
    return u.toString();
  }

  async account(): Promise<{ email: string }> {
    const me = await dmsJsonOrThrow<{ mail?: string | null; userPrincipalName?: string }>(await this.f(`${this.base}/me?$select=mail,userPrincipalName`), 'Graph /me');
    return { email: (me.mail || me.userPrincipalName || '').toLowerCase() };
  }

  private async childFolders(driveId: string, itemId: string, parentPath: string): Promise<DmsFolderDTO[]> {
    const out: DmsFolderDTO[] = [];
    let url: string | undefined = `${this.base}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/children?$top=200&$select=id,name,folder,webUrl,parentReference`;
    let guard = 0;
    while (url && guard++ < 50) {
      const r: { value?: GraphItem[]; '@odata.nextLink'?: string } = await dmsJsonOrThrow(await this.f(url), 'Graph children');
      for (const it of r.value ?? []) if (it.folder) out.push({ id: `${driveId}|${it.id}`, name: it.name ?? it.id, path: joinPath(parentPath, it.name ?? it.id), webUrl: it.webUrl ?? null });
      url = r['@odata.nextLink'] ? this.follow(r['@odata.nextLink']) : undefined;
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async listFolders(parentId?: string, parentPath = ''): Promise<DmsFolderDTO[]> {
    if (parentId) {
      const ref = splitGraphFolderId(parentId);
      if (!ref) throw new DmsProviderError('Unknown folder', 400);
      return this.childFolders(ref.driveId, ref.itemId, parentPath);
    }
    // Root: the user's OneDrive plus the document libraries of followed SharePoint sites.
    const out: DmsFolderDTO[] = [];
    const drive = await this.f(`${this.base}/me/drive/root?$select=id,name,webUrl,parentReference`);
    if (drive.ok) {
      const root = await drive.json() as GraphItem;
      if (root.parentReference?.driveId) out.push({ id: `${root.parentReference.driveId}|${root.id}`, name: 'My OneDrive', path: '/OneDrive', webUrl: root.webUrl ?? null });
    }
    const sites = await this.f(`${this.base}/me/followedSites?$select=id,displayName,webUrl`);
    if (sites.ok) {
      const list = ((await sites.json()) as { value?: Array<{ id: string; displayName?: string; webUrl?: string }> }).value ?? [];
      for (const s of list.slice(0, 20)) {
        const d = await this.f(`${this.base}/sites/${encodeURIComponent(s.id)}/drive/root?$select=id,webUrl,parentReference`);
        if (!d.ok) continue;
        const root = await d.json() as GraphItem;
        if (root.parentReference?.driveId) out.push({ id: `${root.parentReference.driveId}|${root.id}`, name: s.displayName ?? 'Site', path: `/Sites/${s.displayName ?? s.id}`, webUrl: root.webUrl ?? s.webUrl ?? null });
      }
    }
    return out;
  }

  async sync(folderId: string, cursor: string | null, known: Record<string, string>): Promise<DmsSyncPage> {
    const ref = splitGraphFolderId(folderId);
    if (!ref) throw new DmsProviderError('Unknown folder', 400);
    const full = !cursor;
    const folders: Record<string, string> = full ? { [ref.itemId]: '' } : { ...known, [ref.itemId]: '' };
    const files = new Map<string, DmsRemoteFile>();
    const removedIds: string[] = [];
    const removedFolderPaths: string[] = [];
    let url: string | undefined = cursor
      ? this.follow(cursor)
      : `${this.base}/drives/${encodeURIComponent(ref.driveId)}/items/${encodeURIComponent(ref.itemId)}/delta?$select=id,name,eTag,cTag,size,webUrl,file,folder,deleted,root,parentReference`;
    let deltaLink: string | null = null;
    let guard = 0;
    while (url && guard++ < 500) {
      const res = await this.f(url);
      if (res.status === 410) throw new DmsCursorExpiredError();
      const r: { value?: GraphItem[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string } = await dmsJsonOrThrow(res, 'Graph delta');
      for (const it of r.value ?? []) {
        if (it.id === ref.itemId) continue;
        if (it.deleted) {
          if (folders[it.id] !== undefined) { removedFolderPaths.push(folders[it.id]!); delete folders[it.id]; }
          files.delete(it.id);
          removedIds.push(it.id);
          continue;
        }
        const parentPath = it.parentReference?.id ? folders[it.parentReference.id] : undefined;
        if (it.folder) {
          if (parentPath === undefined) {
            if (folders[it.id] !== undefined) { removedFolderPaths.push(folders[it.id]!); delete folders[it.id]; }
            continue;
          }
          const path = joinPath(parentPath, it.name ?? it.id);
          if (folders[it.id] !== undefined && folders[it.id] !== path && !full) removedFolderPaths.push(folders[it.id]!);
          folders[it.id] = path;
          continue;
        }
        if (!it.file) continue;
        if (parentPath === undefined) { removedIds.push(it.id); continue; }
        const name = it.name ?? it.id;
        files.set(it.id, {
          id: it.id, name, path: joinPath(parentPath, name), mimeType: it.file.mimeType ?? 'application/octet-stream',
          etag: it.cTag || it.eTag || '', size: it.size ?? null, webUrl: it.webUrl ?? '',
          ref: { driveId: it.parentReference?.driveId ?? ref.driveId },
        });
        if (files.size >= DMS_MAX_FILES_PER_RUN) break;
      }
      if (r['@odata.deltaLink']) { deltaLink = r['@odata.deltaLink']; break; }
      url = r['@odata.nextLink'] ? this.follow(r['@odata.nextLink']) : undefined;
    }
    if (!deltaLink) throw new DmsProviderError('Graph delta did not finish (no deltaLink)', 502);
    return { full, files: [...files.values()], removedIds, removedFolderPaths, cursor: this.follow(deltaLink), folders };
  }

  // ─── Phase 5 (agent L): live search, single-file lookup, change-notification subscriptions ───

  /** Microsoft Search API over drive items the user can read (OneDrive and SharePoint). */
  async search(query: string, limit = 25): Promise<DmsSearchResultDTO[]> {
    const res = await this.f(`${this.base}/search/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: [{ entityTypes: ['driveItem'], query: { queryString: query }, from: 0, size: Math.min(50, Math.max(1, limit)) }] }),
    });
    type Hit = { hitId?: string; resource?: GraphItem & { lastModifiedDateTime?: string } };
    const r = await dmsJsonOrThrow<{ value?: Array<{ hitsContainers?: Array<{ hits?: Hit[] }> }> }>(res, 'Graph search');
    const hits = (r.value ?? []).flatMap((v) => v.hitsContainers ?? []).flatMap((c) => c.hits ?? []);
    const out: DmsSearchResultDTO[] = [];
    for (const h of hits) {
      const it = h.resource;
      const driveId = it?.parentReference?.driveId;
      if (!it?.id || !driveId || it.folder) continue;
      const name = it.name ?? it.id;
      const why = dmsImportBlocker(name, it.size ?? null);
      let location: string | null = null;
      if (it.parentReference?.path) {
        try { location = decodeURIComponent(it.parentReference.path.replace(/^\/drives\/[^/]+\/root:?/, '')) || '/'; } catch { location = null; }
      }
      out.push({
        id: `${driveId}|${it.id}`, name, mimeType: it.file?.mimeType ?? 'application/octet-stream', webUrl: it.webUrl ?? null,
        modifiedAt: it.lastModifiedDateTime ?? null, size: it.size ?? null, location, importable: !why, reason: why,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** One file by `<driveId>|<itemId>` (null for folders and deleted items). */
  async file(ref: string): Promise<DmsRemoteFile | null> {
    const r0 = splitGraphFolderId(ref);
    if (!r0) return null;
    const res = await this.f(`${this.base}/drives/${encodeURIComponent(r0.driveId)}/items/${encodeURIComponent(r0.itemId)}?$select=id,name,eTag,cTag,size,webUrl,file,folder,deleted,parentReference`);
    if (res.status === 404) return null;
    const it = await dmsJsonOrThrow<GraphItem>(res, 'Graph item');
    if (!it.file || it.deleted) return null;
    const name = it.name ?? it.id;
    return {
      id: it.id, name, path: `/${name}`, mimeType: it.file.mimeType ?? 'application/octet-stream', etag: it.cTag || it.eTag || '',
      size: it.size ?? null, webUrl: it.webUrl ?? '', ref: { driveId: it.parentReference?.driveId ?? r0.driveId },
    };
  }

  /** Creates a change-notification subscription. Graph validates `notificationUrl` before it answers. */
  async subscribe(a: { resource: string; changeType: string; notificationUrl: string; lifecycleNotificationUrl: string; clientState: string; expiresAt: Date }): Promise<{ id: string; expiresAt: Date }> {
    const res = await this.f(`${this.base}/subscriptions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        changeType: a.changeType, notificationUrl: a.notificationUrl, lifecycleNotificationUrl: a.lifecycleNotificationUrl,
        resource: a.resource, expirationDateTime: a.expiresAt.toISOString(), clientState: a.clientState,
      }),
    });
    const r = await dmsJsonOrThrow<{ id?: string; expirationDateTime?: string }>(res, 'Graph create subscription');
    if (!r.id) throw new DmsProviderError('Graph returned no subscription id', 502);
    const exp = r.expirationDateTime ? new Date(r.expirationDateTime) : a.expiresAt;
    return { id: r.id, expiresAt: Number.isNaN(exp.getTime()) ? a.expiresAt : exp };
  }

  /** Extends a subscription (PATCH expirationDateTime). Returns null when the subscription no longer exists. */
  async renewSubscription(id: string, expiresAt: Date): Promise<{ expiresAt: Date } | null> {
    const res = await this.f(`${this.base}/subscriptions/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expirationDateTime: expiresAt.toISOString() }),
    });
    if (res.status === 404) return null;
    const r = await dmsJsonOrThrow<{ expirationDateTime?: string }>(res, 'Graph renew subscription');
    const exp = r.expirationDateTime ? new Date(r.expirationDateTime) : expiresAt;
    return { expiresAt: Number.isNaN(exp.getTime()) ? expiresAt : exp };
  }

  async deleteSubscription(id: string): Promise<void> {
    const res = await this.f(`${this.base}/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw new DmsProviderError(`Graph delete subscription failed (${res.status})`, res.status);
  }

  async download(file: DmsRemoteFile): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
    const driveId = file.ref.driveId ?? '';
    const res = await this.f(`${this.base}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(file.id)}/content`, { raw: true, redirect: 'manual', headers: { Accept: '*/*' } });
    let body = res;
    if (res.status >= 300 && res.status < 400) {
      // /content answers with a redirect to a short-lived pre-authenticated URL: fetch it without our token,
      // after the SSRF guard (the target comes from the provider).
      const loc = res.headers.get('location');
      if (!loc) throw new DmsProviderError('Graph download returned no location', 502);
      const target = await assertSafeConnectorUrl(new URL(loc, this.base).toString());
      body = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    }
    return { name: file.name, mimeType: file.mimeType, buffer: await dmsBufferCapped(body, 'Graph download') };
  }
}

/** Why a remote file cannot be imported into Vault (unsupported type, too large), or null. */
export function dmsImportBlocker(name: string, size: number | null, supported = true): string | null {
  if (!supported) return 'This file type cannot be exported';
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (!ext || !(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) return `Unsupported file type${ext ? ` (.${ext})` : ''}`;
  if (size != null && size > MAX_FILE_BYTES) return 'Larger than the upload limit';
  return null;
}

export function dmsRemoteClient(provider: DmsProviderName, tokens: Pick<DmsTokenSource, 'accessToken' | 'refresh'>): GoogleDriveClient | GraphDriveClient {
  return provider === 'google_drive' ? new GoogleDriveClient(tokens) : new GraphDriveClient(tokens);
}

/** Next scheduled run for a sync, or null for manual syncs. */
export function dmsSyncDue(s: { schedule: 'hourly' | 'daily' | 'manual'; lastSyncAt: Date | null }, now: Date): boolean {
  if (s.schedule === 'manual') return false;
  if (!s.lastSyncAt) return true;
  const interval = s.schedule === 'hourly' ? 3600_000 : 24 * 3600_000;
  return now.getTime() - new Date(s.lastSyncAt).getTime() >= interval - 30_000;
}

// ═════════════════════════════════════ outbound queue (API + worker) ═════════════════════════════════════

/** Normalized thread key of a Message-ID (no brackets, lowercased): what inbound In-Reply-To values are matched against. */
export const channelsThreadKey = (messageId: string): string => messageId.replace(/[<>]/g, '').trim().toLowerCase();

/** First web origin (links in emails and Slack replies). */
export function channelsWebOrigin(): string {
  return trimSlash((env('WEB_ORIGIN') || 'http://localhost:3000').split(',')[0]!.trim());
}

/**
 * Stores an outbound email (status 'queued') with a stable Message-ID and queues its delivery.
 * Delivery failures never throw here: the worker tick retries queued rows.
 */
export async function queueChannelsEmail(a: {
  workspaceId: string; to: string; subject: string; body: string; replyTo: string | null;
  inReplyTo?: string | null; references?: string[]; metadata?: Record<string, unknown>; enqueue?: boolean;
}): Promise<{ id: string; messageId: string }> {
  const id = channelsNewOutboundId();
  const messageId = channelsMessageId(id);
  await getDb().insert(outboundMessages).values({
    id, workspaceId: a.workspaceId, channel: 'email', to: a.to.slice(0, 320), subject: a.subject.slice(0, 500), body: a.body.slice(0, 50_000),
    threadKey: channelsThreadKey(messageId), status: 'queued',
    metadata: {
      ...(a.metadata ?? {}), messageId, replyTo: a.replyTo,
      inReplyTo: a.inReplyTo ? `<${channelsThreadKey(a.inReplyTo)}>` : null,
      references: (a.references ?? []).slice(-20).map((r) => `<${channelsThreadKey(r)}>`),
    },
  });
  if (a.enqueue !== false) {
    try {
      await enqueueChannels({ action: 'deliver', messageId: id });
    } catch { /* the worker tick picks up queued rows */ }
  }
  return { id, messageId };
}

/**
 * Delivers one queued outbound email through the configured transport. Claims the row first so a job and
 * the tick never send it twice. Returns the final status, or 'skipped' when the row is not deliverable.
 */
export async function deliverChannelsMessage(id: string, transport?: ChannelsEmailTransport): Promise<'sent' | 'logged' | 'failed' | 'skipped'> {
  const db = getDb();
  const claimedAt = new Date().toISOString();
  const [row] = await db.update(outboundMessages)
    .set({ metadata: sql`${outboundMessages.metadata} || ${JSON.stringify({ claimedAt })}::jsonb` })
    .where(and(
      eq(outboundMessages.id, id), eq(outboundMessages.status, 'queued'), eq(outboundMessages.channel, 'email'),
      sql`(${outboundMessages.metadata}->>'claimedAt' is null or (${outboundMessages.metadata}->>'claimedAt')::timestamptz < now() - interval '5 minutes')`,
    )).returning();
  if (!row) return 'skipped';
  const m = (row.metadata ?? {}) as { messageId?: string; replyTo?: string | null; inReplyTo?: string | null; references?: string[]; attempts?: number };
  const t = transport ?? channelsEmailTransport().transport;
  try {
    const r = await t.send({
      from: channelsEmailFrom(), to: row.to, replyTo: m.replyTo ?? null, subject: row.subject, text: row.body,
      messageId: m.messageId ?? `<${row.threadKey}>`, inReplyTo: m.inReplyTo ?? null, references: m.references ?? [],
    });
    await db.update(outboundMessages).set({ status: r.status, providerId: r.providerId, error: null }).where(eq(outboundMessages.id, id));
    return r.status;
  } catch (e) {
    const attempts = (m.attempts ?? 0) + 1;
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    // Up to 3 attempts (the tick retries queued rows after the claim expires), then failed.
    await db.update(outboundMessages).set({
      status: attempts >= 3 ? 'failed' : 'queued', error,
      metadata: sql`${outboundMessages.metadata} || ${JSON.stringify({ attempts, claimedAt })}::jsonb`,
    }).where(eq(outboundMessages.id, id));
    return attempts >= 3 ? 'failed' : 'skipped';
  }
}
