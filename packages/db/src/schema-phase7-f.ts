import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { groups } from './schema-phase2.js';
import { memories, messages, threads, users, workspaces } from './schema.js';

// Phase 7 — F (file outputs, Outlook agents, memory). Every table has `metadata jsonb`.
// Dev SQL: packages/db/dev/phase7-f.sql

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

export type MemorySuggestionStatus = 'pending' | 'accepted' | 'dismissed';

/** "Remember this?" card: a durable preference the assistant inferred from an Assist turn, awaiting the user's answer. */
export const memorySuggestions = pgTable('memory_suggestions', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  threadId: uuid('thread_id').references(() => threads.id, { onDelete: 'cascade' }),
  messageId: uuid('message_id').references(() => messages.id, { onDelete: 'cascade' }),
  category: text('category').notNull().default('other'),
  content: text('content').notNull(),
  /** Why the assistant thinks this is a lasting preference (shown on the card). */
  reason: text('reason').notNull().default(''),
  status: text('status').$type<MemorySuggestionStatus>().notNull().default('pending'),
  /** The memory created when the suggestion was accepted. */
  memoryId: uuid('memory_id').references(() => memories.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
}, (t) => [
  index('memory_suggestions_user_idx').on(t.userId, t.status),
  index('memory_suggestions_msg_idx').on(t.messageId),
]);

/** Which memories shaped an assistant message (rendered as memory citations). Content is snapshotted so the citation survives edits. */
export const messageMemories = pgTable('message_memories', {
  id: id(),
  workspaceId: wsRef(),
  messageId: uuid('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
  memoryId: uuid('memory_id').references(() => memories.id, { onDelete: 'set null' }),
  category: text('category').notNull().default('other'),
  content: text('content').notNull(),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('message_memories_uq').on(t.messageId, t.memoryId),
  index('message_memories_msg_idx').on(t.messageId),
]);

/**
 * Admin switch for memory per user group. Any "off" row for one of a user's groups turns memory off;
 * otherwise any "on" row turns it on; otherwise the workspace setting applies.
 */
export const memoryGroupPolicies = pgTable('memory_group_policies', {
  id: id(),
  workspaceId: wsRef(),
  groupId: uuid('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('memory_group_policies_uq').on(t.workspaceId, t.groupId)]);

export type TriageStatus = 'suggested' | 'applied' | 'dismissed';

/** Results of "triage my inbox": one row per mailbox thread classified by matter / project, with its apply state. */
export const mailTriageItems = pgTable('mail_triage_items', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  connectionId: uuid('connection_id').notNull(),
  /** Groups the items of one triage run. */
  runId: uuid('run_id').notNull(),
  threadId: text('thread_id').notNull(),
  subject: text('subject').notNull().default(''),
  fromName: text('from_name').notNull().default(''),
  snippet: text('snippet').notNull().default(''),
  suggestedProjectId: uuid('suggested_project_id'),
  suggestedMatterId: uuid('suggested_matter_id'),
  confidence: text('confidence').notNull().default('low'),
  reason: text('reason').notNull().default(''),
  status: text('status').$type<TriageStatus>().notNull().default('suggested'),
  filingId: uuid('filing_id'),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('mail_triage_user_idx').on(t.userId, t.runId), index('mail_triage_run_idx').on(t.runId)]);
