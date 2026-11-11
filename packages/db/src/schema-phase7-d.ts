import { index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users, workspaces } from './schema.js';
import { playbooks } from './schema-phase2.js';

// Phase 7 — D (playbook review upgrades). Every table has `metadata jsonb`.
// Columns added to existing tables (playbook_rules) are declared in schema-phase2.ts, marked "Phase 7 — D".
// Dev SQL: packages/db/dev/phase7-d.sql.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/** Editor / viewer roles on a playbook (the owner is playbooks.owner_id). */
export const playbookMembers = pgTable('playbook_members', {
  playbookId: uuid('playbook_id').notNull().references(() => playbooks.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').$type<'editor' | 'viewer'>().notNull(),
  addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.playbookId, t.userId] }), index('playbook_members_user_idx').on(t.userId)]);

/**
 * A playbook-builder conversation: uploaded templates / precedents (with their text), the chat, the draft
 * rules (each citing the source clauses it came from) and the last test run on a sample contract.
 */
export const playbookBuilderSessions = pgTable('playbook_builder_sessions', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Set once the draft is saved as a playbook. */
  playbookId: uuid('playbook_id').references(() => playbooks.id, { onDelete: 'set null' }),
  name: text('name').notNull().default('New playbook'),
  contractType: text('contract_type').notNull().default('General'),
  partySide: text('party_side').notNull().default(''),
  status: text('status').$type<'drafting' | 'saved'>().notNull().default('drafting'),
  sources: jsonb('sources').$type<Record<string, unknown>[]>().notNull().default([]),
  messages: jsonb('messages').$type<Record<string, unknown>[]>().notNull().default([]),
  draft: jsonb('draft').$type<Record<string, unknown>[]>().notNull().default([]),
  test: jsonb('test').$type<Record<string, unknown> | null>(),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('playbook_builder_sessions_user_idx').on(t.workspaceId, t.userId)]);
