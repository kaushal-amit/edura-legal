// Phase 5 — Mailboxes (Gmail, Outlook via Microsoft Graph): zod schemas and DTOs. Owned by agent L (docs/06-phase5-contracts.md).
import { z } from 'zod';

export const MAIL_PROVIDERS = ['gmail', 'outlook'] as const;
export type MailProviderName = (typeof MAIL_PROVIDERS)[number];

export const MAIL_PROVIDER_LABELS: Record<MailProviderName, string> = { gmail: 'Gmail', outlook: 'Outlook' };

export const MAILBOX_STATUSES = ['active', 'expired', 'revoked', 'error'] as const;
export type MailboxStatus = (typeof MAILBOX_STATUSES)[number];

export const MAIL_FILING_STATUSES = ['queued', 'filed', 'failed'] as const;
export type MailFilingStatus = (typeof MAIL_FILING_STATUSES)[number];

/** Gmail users.watch must be renewed at least every 7 days; Graph mail subscriptions last at most 10,080 minutes. */
export const GMAIL_WATCH_MAX_MS = 7 * 24 * 3600_000;
export const GRAPH_MAIL_WATCH_MAX_MINUTES = 10_080;

export const MAIL_MAX_THREAD_MESSAGES = 50;
export const MAIL_MAX_ATTACHMENTS = 20;
export const MAIL_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export interface MailProviderDTO {
  provider: MailProviderName;
  label: string;
  /** False when the OAuth client id/secret are not set on the server. */
  configured: boolean;
  scopes: string[];
  /** Push notifications available (Gmail: a Pub/Sub topic and push token; Outlook: a public HTTPS API URL). */
  pushAvailable: boolean;
}

export interface MailboxConnectionDTO {
  id: string;
  provider: MailProviderName;
  accountEmail: string;
  status: MailboxStatus;
  error: string | null;
  push: {
    enabled: boolean;
    expiresAt: string | null;
    /** Messages that arrived since the mailbox was last opened in Edura (push only). */
    newMessages: number;
    lastNotificationAt: string | null;
    error: string | null;
  };
  filings: number;
  createdAt: string;
}

export const MailThreadQuerySchema = z.object({
  q: z.string().trim().max(300).optional(),
  pageToken: z.string().trim().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type MailThreadQuery = z.infer<typeof MailThreadQuerySchema>;

export interface MailThreadSummaryDTO {
  id: string;
  subject: string;
  from: string;
  snippet: string;
  date: string | null;
  messageCount: number;
  hasAttachments: boolean;
  /** Already filed to a matter or project from this mailbox. */
  filed: boolean;
}

export interface MailThreadListDTO {
  threads: MailThreadSummaryDTO[];
  nextPageToken: string | null;
}

export interface MailAttachmentDTO {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
}

export interface MailMessageDTO {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  date: string | null;
  subject: string;
  /** Plain text body (HTML converted). */
  body: string;
  attachments: MailAttachmentDTO[];
}

export interface MailThreadDTO {
  id: string;
  subject: string;
  messages: MailMessageDTO[];
  filings: MailFilingDTO[];
}

export const FileMailThreadSchema = z.object({
  matterId: z.string().uuid().nullish(),
  projectId: z.string().uuid().nullish(),
  includeAttachments: z.boolean().default(true),
}).refine((b) => Boolean(b.matterId) !== Boolean(b.projectId), { message: 'Choose a matter or a Vault project' });
export type FileMailThreadInput = z.infer<typeof FileMailThreadSchema>;

export interface MailFilingDTO {
  id: string;
  connectionId: string;
  threadId: string | null;
  messageId: string;
  subject: string;
  project: { id: string; name: string } | null;
  matter: { id: string; name: string } | null;
  fileIds: string[];
  status: MailFilingStatus;
  error: string | null;
  filedBy: { id: string; name: string } | null;
  createdAt: string;
}

export const MailPushSchema = z.object({ enabled: z.boolean() });
