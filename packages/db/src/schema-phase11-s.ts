import { sql } from 'drizzle-orm';
import { jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema.js';

// Phase 11 — agent S1 (security fixes). Dev SQL: packages/db/dev/phase11-s.sql (lead folds it into migration 0010).

/**
 * Email verification for password signups (review finding F1). One row per user.
 * A user with a row whose `verifiedAt` is null has not proved they own the address yet: pending workspace
 * invitations for that email are not accepted until they do. Users without a row (accounts created before
 * Phase 11, or through SSO / SCIM, where the identity provider vouches for the address) count as verified.
 * Only the sha256 hex of the token is stored; tokens expire 24 hours after they are sent.
 */
export const userEmailVerifications = pgTable('user_email_verifications', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  tokenHash: text('token_hash'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('user_email_verifications_token_uq').on(t.tokenHash).where(sql`${t.tokenHash} is not null`)]);
