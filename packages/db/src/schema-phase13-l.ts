import { boolean, index, jsonb, pgTable, real, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type {
  AskLegalCitationDTO, AskLegalConfidence, AskLegalConfig, AskLegalContext, AskLegalStatus, AskLegalTemplate, AskLegalTopic,
} from '@edura/shared';
import { users, workspaces } from './schema.js';
import { intakeRequests } from './schema-phase3.js';

// Phase 13 — L1: Ask Legal (business self-service). One configuration per workspace and one row per question.
// Dev SQL: packages/db/dev/phase13-l.sql (the lead folds it into a migration).

const ts = (name: string) => timestamp(name, { withTimezone: true });
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/** The legal team's Ask Legal configuration (approved knowledge, routing rules, audience, NDA template). */
export const askLegalConfigs = pgTable('ask_legal_configs', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  config: jsonb('config').$type<AskLegalConfig>().notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Where an answer's evidence came from (ids only), kept for audit: every id is inside the approved set. */
export interface AskLegalEvidence {
  approvedProjectIds: string[];
  approvedPlaybookIds: string[];
  fileIds: string[];
  playbookIds: string[];
  chunkIds: string[];
}

/** One question (or NDA / contract-review template use) from a business user. */
export const askLegalQuestions = pgTable('ask_legal_questions', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  template: text('template').$type<AskLegalTemplate>().notNull().default('policy'),
  status: text('status').$type<AskLegalStatus>().notNull(),
  /** The question as stored (DLP-redacted when the workspace policy redacts). */
  question: text('question').notNull(),
  context: jsonb('context').$type<AskLegalContext>().notNull().default({}),
  topic: text('topic').$type<AskLegalTopic>().notNull().default('other'),
  /** Shown to the business user only when status = 'answered'. */
  answer: text('answer'),
  /** Draft for the lawyer (routed or not covered questions); never returned to the business user. */
  draft: text('draft'),
  citations: jsonb('citations').$type<AskLegalCitationDTO[]>().notNull().default([]),
  coverage: real('coverage'),
  confidence: text('confidence').$type<AskLegalConfidence>(),
  reason: text('reason'),
  matchedRule: jsonb('matched_rule').$type<{ id: string; name: string; kind: string; message: string } | null>(),
  evidence: jsonb('evidence').$type<AskLegalEvidence>(),
  intakeRequestId: uuid('intake_request_id').references(() => intakeRequests.id, { onDelete: 'set null' }),
  helpful: boolean('helpful'),
  feedbackComment: text('feedback_comment'),
  feedbackAt: ts('feedback_at'),
  promotedFileId: uuid('promoted_file_id'),
  promotedAt: ts('promoted_at'),
  /** Template outputs (NDA fields, generated document markdown, issues). */
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  index('ask_legal_questions_ws_idx').on(t.workspaceId, t.createdAt),
  index('ask_legal_questions_user_idx').on(t.workspaceId, t.userId, t.createdAt),
  index('ask_legal_questions_request_idx').on(t.intakeRequestId),
]);
