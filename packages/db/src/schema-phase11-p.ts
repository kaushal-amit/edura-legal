import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { InsightsSeriesDTO, InsightsSpec } from '@edura/shared';
import { users, workspaces } from './schema.js';

// Phase 11 — B3: preview terms, optional AI service acceptances, support requests, saved insight questions and the
// sensitive-exports policy. Dev SQL: packages/db/dev/phase11-p.sql (the lead folds it into migration 0010).

const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const ts = (name: string) => timestamp(name, { withTimezone: true });
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/** One row per workspace and preview-terms version: who accepted, and when. */
export const previewTermsAcceptances = pgTable('preview_terms_acceptances', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  termsVersion: text('terms_version').notNull(),
  acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
  acceptedAt: ts('accepted_at').notNull().defaultNow(),
  metadata: meta(),
}, (t) => [uniqueIndex('preview_terms_acceptances_uq').on(t.workspaceId, t.termsVersion)]);

/**
 * Optional AI services (different data handling): accepted once per disclosure version by an admin, then switched on or off.
 * No row = not accepted = off.
 */
export const aiServiceSettings = pgTable('ai_service_settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  serviceId: text('service_id').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  acceptedVersion: text('accepted_version'),
  acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
  acceptedAt: ts('accepted_at'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  metadata: meta(),
}, (t) => [uniqueIndex('ai_service_settings_uq').on(t.workspaceId, t.serviceId)]);

/** In-app support requests ("SUP-0001"); attachments are files tagged with metadata.supportRequestId. */
export const supportRequests = pgTable('support_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  reference: text('reference').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  subject: text('subject').notNull(),
  description: text('description').notNull(),
  severity: text('severity').notNull(),
  category: text('category').notNull(),
  status: text('status').notNull().default('open'),
  objectType: text('object_type'),
  objectId: uuid('object_id'),
  objectLink: text('object_link'),
  /** The support tier at creation (targets are computed from it). */
  supportTier: text('support_tier').notNull().default('standard'),
  responseDueAt: ts('response_due_at'),
  firstResponseAt: ts('first_response_at'),
  resolvedAt: ts('resolved_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  metadata: meta(),
}, (t) => [
  uniqueIndex('support_requests_ref_uq').on(t.workspaceId, t.reference),
  index('support_requests_ws_idx').on(t.workspaceId, t.createdAt),
  index('support_requests_status_idx').on(t.status, t.createdAt),
]);

export const supportComments = pgTable('support_comments', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: uuid('request_id').notNull().references(() => supportRequests.id, { onDelete: 'cascade' }),
  authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
  authorName: text('author_name').notNull(),
  /** Written by a support operator (not a member of the workspace). */
  fromSupport: boolean('from_support').notNull().default(false),
  body: text('body').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('support_comments_req_idx').on(t.requestId, t.createdAt)]);

/** Saved analytics questions over the Insights metrics: re-run on demand, optionally emailed weekly. */
export const savedInsightQuestions = pgTable('saved_insight_questions', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  question: text('question').notNull().default(''),
  spec: jsonb('spec').$type<InsightsSpec>().notNull(),
  scheduleWeekly: boolean('schedule_weekly').notNull().default(false),
  /** 0 = Sunday … 6 = Saturday (UTC). */
  scheduleDay: integer('schedule_day').notNull().default(1),
  lastRunAt: ts('last_run_at'),
  lastSentAt: ts('last_sent_at'),
  lastResult: jsonb('last_result').$type<InsightsSeriesDTO | null>(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  index('saved_insight_questions_ws_idx').on(t.workspaceId),
  index('saved_insight_questions_sched_idx').on(t.scheduleDay).where(sql`${t.scheduleWeekly}`),
]);

/** Which roles hold the sensitive-exports capability (usage and audit exports). No row = owners and admins. */
export const exportPolicies = pgTable('export_policies', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  sensitiveExportRoles: text('sensitive_export_roles').array().notNull().default(sql`ARRAY['owner','admin']::text[]`),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
