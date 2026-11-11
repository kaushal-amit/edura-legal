import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { files, threads, users, workspaces } from './schema.js';

// Phase 7 — A (Assist upgrades). Every table has `metadata jsonb`.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/** A4: saved writing styles — personal (owner only) or workspace (shared with every member). */
export const writingStyles = pgTable('writing_styles', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  instructions: text('instructions').notNull(),
  exampleText: text('example_text'),
  scope: text('scope').$type<'personal' | 'workspace'>().notNull().default('personal'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('writing_styles_ws_idx').on(t.workspaceId, t.scope), index('writing_styles_owner_idx').on(t.ownerId)]);

/** A3: saved knowledge-source filters per user; at most one default per (user, source). */
export const sourceFilters = pgTable('source_filters', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull(),
  name: text('name').notNull(),
  filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
  isDefault: boolean('is_default').notNull().default(false),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('source_filters_user_idx').on(t.userId, t.sourceId)]);

/** A5/A6: Assist workspace settings kept apart from WorkspaceSettings. */
export const assistSettings = pgTable('assist_settings', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  /** Model ids the admin allows in the picker (empty = all models of the allowed tiers). */
  allowedModels: jsonb('allowed_models').$type<string[]>().notNull().default([]),
  webSearchNotice: boolean('web_search_notice').notNull().default(true),
  metadata: meta(),
  updatedAt: updatedAt(),
});

/** A7: translations (text or file). The output is always a new file; originals are never overwritten. */
export const translations = pgTable('translations', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'text' | 'docx' | 'plain'>().notNull(),
  sourceName: text('source_name').notNull(),
  sourceFileId: uuid('source_file_id').references(() => files.id, { onDelete: 'set null' }),
  sourceLanguage: text('source_language'),
  targetLanguage: text('target_language').notNull(),
  resultText: text('result_text'),
  outputFileId: uuid('output_file_id').references(() => files.id, { onDelete: 'set null' }),
  savedFileId: uuid('saved_file_id').references(() => files.id, { onDelete: 'set null' }),
  paragraphs: integer('paragraphs').notNull().default(0),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('translations_user_idx').on(t.userId, t.createdAt)]);

/** A9: named drafts held by a thread (document or email layout). */
export const threadDrafts = pgTable('thread_drafts', {
  id: id(),
  workspaceId: wsRef(),
  threadId: uuid('thread_id').notNull().references(() => threads.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  layout: text('layout').$type<'document' | 'email'>().notNull().default('document'),
  /** { to, cc, subject } for the email layout. */
  email: jsonb('email').$type<{ to: string; cc: string; subject: string }>().notNull().default({ to: '', cc: '', subject: '' }),
  body: text('body').notNull().default(''),
  sourceMessageId: uuid('source_message_id'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('thread_drafts_thread_idx').on(t.threadId, t.createdAt)]);
