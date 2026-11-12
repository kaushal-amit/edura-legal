import { boolean, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users, workspaces } from './schema.js';

// Phase 8 — agent M tables (email preferences, SCIM profile attributes). Every table has `metadata jsonb`.
// usage_events also gains matter_id / client_matter_id (see migration 0008_phase8 and schema.ts, marked Phase 8 — M).

const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});

/** Per-user, per-workspace email preferences. `types[type] === false` turns that email type off; a missing key means on. */
export const emailPreferences = pgTable('email_preferences', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  types: jsonb('types').$type<Record<string, boolean>>().notNull().default({}),
  /** true: one summary email per day instead of an email per notification. */
  digest: boolean('digest').notNull().default(false),
  lastDigestAt: timestamp('last_digest_at', { withTimezone: true }),
  metadata: meta(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })]);

/** Profile attributes used for usage breakdowns (job title, practice area); filled from SCIM or by an admin. */
export const userProfileAttrs = pgTable('user_profile_attrs', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  jobTitle: text('job_title').notNull().default(''),
  practiceArea: text('practice_area').notNull().default(''),
  department: text('department').notNull().default(''),
  source: text('source').$type<'scim' | 'admin'>().notNull().default('scim'),
  metadata: meta(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.userId] }),
  index('user_profile_attrs_pa_idx').on(t.workspaceId, t.practiceArea),
]);
