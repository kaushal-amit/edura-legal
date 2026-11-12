// Phase 4 — Channels (inbound/outbound email, Slack): zod schemas and DTOs. Owned by agent X (docs/05-phase4-contracts.md).
import { z } from 'zod';

// ---------- Enums ----------
export const CHANNEL_INBOX_TARGETS = ['intake', 'matters'] as const;
export type ChannelInboxTarget = (typeof CHANNEL_INBOX_TARGETS)[number];

export const CHANNEL_OUTBOUND_STATUSES = ['queued', 'sent', 'failed', 'logged'] as const;
export type ChannelOutboundStatus = (typeof CHANNEL_OUTBOUND_STATUSES)[number];

export const CHANNEL_NAMES = ['email', 'slack'] as const;
export type ChannelName = (typeof CHANNEL_NAMES)[number];

/** Email transports: `log` stores the message only (default); `postmark` sends through the Postmark HTTP API. */
export const CHANNEL_EMAIL_TRANSPORTS = ['log', 'postmark', 'smtp'] as const;
export type ChannelEmailTransportName = (typeof CHANNEL_EMAIL_TRANSPORTS)[number];

/** Limits for the inbound email webhook. */
export const CHANNEL_EMAIL_MAX_ATTACHMENTS = 10;
export const CHANNEL_EMAIL_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const CHANNEL_EMAIL_MAX_BODY_CHARS = 20_000;

// ---------- Email inboxes ----------
export const CreateChannelInboxSchema = z.object({
  target: z.enum(CHANNEL_INBOX_TARGETS).default('intake'),
  /** The provider's inbound address that forwards to this webhook (shown as Reply-To on outbound mail). */
  address: z.string().trim().email().max(320).nullable().optional(),
  /** Email requester updates (intake) or task notifications (matters) from this inbox. Default true. */
  notify: z.boolean().optional(),
});
export type CreateChannelInboxInput = z.infer<typeof CreateChannelInboxSchema>;

export const UpdateChannelInboxSchema = z.object({
  target: z.enum(CHANNEL_INBOX_TARGETS).optional(),
  address: z.string().trim().email().max(320).nullable().optional(),
  enabled: z.boolean().optional(),
  notify: z.boolean().optional(),
});
export type UpdateChannelInboxInput = z.infer<typeof UpdateChannelInboxSchema>;

export interface ChannelInboxDTO {
  id: string;
  kind: 'email';
  target: ChannelInboxTarget;
  /** Opaque routing token in the webhook path (not a secret by itself). */
  token: string;
  /** Address used as Reply-To on outbound mail, or null when none is known. */
  address: string | null;
  enabled: boolean;
  notify: boolean;
  /** Full webhook URL to paste into the mail provider (without credentials). */
  webhookUrl: string;
  lastInboundAt: string | null;
  inboundCount: number;
  createdAt: string;
}

/** Returned once on create / rotate: the webhook secret is never shown again. */
export interface ChannelInboxSecretDTO {
  inbox: ChannelInboxDTO;
  secret: string;
  /** The webhook URL with the secret as basic-auth credentials (Postmark style). */
  webhookUrlWithAuth: string;
}

// ---------- Outbound ----------
export const ChannelOutboundQuerySchema = z.object({
  channel: z.enum(CHANNEL_NAMES).optional(),
  status: z.enum(CHANNEL_OUTBOUND_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface ChannelOutboundDTO {
  id: string;
  channel: ChannelName;
  to: string;
  subject: string;
  body: string;
  threadKey: string | null;
  status: ChannelOutboundStatus;
  providerId: string | null;
  error: string | null;
  /** What it is about, e.g. an intake request reference or a task title. */
  about: string | null;
  createdAt: string;
}

export interface ChannelStatusDTO {
  emailTransport: ChannelEmailTransportName;
  /** True when the configured transport has what it needs (log is always configured). */
  emailTransportConfigured: boolean;
  emailFrom: string;
  inboundDomain: string | null;
  slackConfigured: boolean;
}

// ---------- Slack ----------
export const SlackInstallationSchema = z.object({
  /** xoxb- bot token. Required on first setup; omit to keep the stored one. */
  botToken: z.string().trim().regex(/^xox[a-z]-[A-Za-z0-9-]{8,}$/, 'Paste the bot token (xoxb-…)').optional(),
  /** Signing secret from the Slack app's Basic Information page. Required on first setup. */
  signingSecret: z.string().trim().regex(/^[A-Za-z0-9]{16,128}$/, 'Paste the signing secret').optional(),
  actingUserId: z.string().uuid().nullable(),
  defaultProjectIds: z.array(z.string().uuid()).max(20).default([]),
  enabled: z.boolean().default(true),
});
export type SlackInstallationInput = z.infer<typeof SlackInstallationSchema>;

export interface SlackInstallationDTO {
  configured: boolean;
  teamId: string | null;
  teamName: string | null;
  botUserId: string | null;
  actingUser: { id: string; name: string; email: string } | null;
  defaultProjects: Array<{ id: string; name: string }>;
  enabled: boolean;
  /** Request URL for the Slack app's Event Subscriptions. */
  eventsUrl: string;
  lastEventAt: string | null;
  updatedAt: string | null;
}
