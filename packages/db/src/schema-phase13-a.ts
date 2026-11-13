import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { ActivationOrgType, ActivationProfile, ActivationStepId, NavMode, SampleResourceType, StarterPackId, WorkspaceRole } from '@edura/shared';
import { users, workflows, workspaces } from './schema.js';

// Phase 13 — A1: guided activation (setup checklists and their step completions), starter packs (sample content,
// tracked per resource so it can be removed in one go), workflow pins, and Academy lesson progress (was Redis).
// Dev SQL: packages/db/dev/phase13-a.sql (the lead folds it into a migration).

const ts = (name: string) => timestamp(name, { withTimezone: true });
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/**
 * One setup checklist: the workspace checklist (scope_key 'workspace', shared by owners and admins) or a member's
 * own (scope_key = the user id). Completion and dismissal live here; the steps are in activation_step_completions.
 */
export const activationChecklists = pgTable('activation_checklists', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  scopeKey: text('scope_key').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  profile: text('profile').$type<ActivationProfile>().notNull().default('in_house'),
  /** The first-run answer to "What kind of team is this workspace for?" (null until answered). */
  orgType: text('org_type').$type<ActivationOrgType>(),
  dismissedAt: ts('dismissed_at'),
  dismissedBy: uuid('dismissed_by').references(() => users.id, { onDelete: 'set null' }),
  completedAt: ts('completed_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('activation_checklists_uq').on(t.workspaceId, t.scopeKey)]);

/**
 * A step reached, once per checklist. completed_at is when the evidence happened (first matching event or row);
 * recorded_at is when it was noticed. Funnel analytics join these to workspaces.created_at.
 */
export const activationStepCompletions = pgTable('activation_step_completions', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  scopeKey: text('scope_key').notNull(),
  stepId: text('step_id').$type<ActivationStepId>().notNull(),
  completedAt: ts('completed_at').notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  /** What showed the step was done, e.g. { kind: 'audit', action: 'contract.review' } or { kind: 'data', table: 'files' }. */
  evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  uniqueIndex('activation_steps_uq').on(t.workspaceId, t.scopeKey, t.stepId),
  index('activation_steps_step_idx').on(t.stepId, t.completedAt),
]);

/** A starter pack loaded into a workspace. removed_at set = its sample content was removed (it can be loaded again). */
export const starterPackLoads = pgTable('starter_pack_loads', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  pack: text('pack').$type<StarterPackId>().notNull(),
  status: text('status').$type<'loading' | 'loaded' | 'removed'>().notNull().default('loading'),
  loadedBy: uuid('loaded_by').references(() => users.id, { onDelete: 'set null' }),
  loadedAt: ts('loaded_at').notNull().defaultNow(),
  removedAt: ts('removed_at'),
}, (t) => [uniqueIndex('starter_pack_loads_uq').on(t.workspaceId, t.pack)]);

/** One sample resource created by a starter pack (the `sample` tag). Removing sample content deletes exactly these. */
export const sampleResources = pgTable('sample_resources', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  pack: text('pack').$type<StarterPackId>().notNull(),
  resourceType: text('resource_type').$type<SampleResourceType>().notNull(),
  resourceId: text('resource_id').notNull(),
  /** e.g. the portal title and intro to restore when the sample portal configuration is removed. */
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('sample_resources_uq').on(t.workspaceId, t.resourceType, t.resourceId),
  index('sample_resources_pack_idx').on(t.workspaceId, t.pack),
]);

/** Workflows pinned to the top of the Workflows page for the whole workspace (built-in or the workspace's own). */
export const workflowPins = pgTable('workflow_pins', {
  workspaceId: wsRef(),
  workflowId: uuid('workflow_id').notNull().references(() => workflows.id, { onDelete: 'cascade' }),
  pinnedBy: uuid('pinned_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.workflowId] })]);

/** Academy lesson progress, per person (moved from the Redis hash edura:academy:<userId>, migrated on first read). */
export const academyProgress = pgTable('academy_progress', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  lessonId: text('lesson_id').notNull(),
  completedAt: ts('completed_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.lessonId] })]);

/**
 * Copyable invite links (work without email delivery). An admin chooses the role and the expiry; single-use links
 * allow one join. The link token is shown once; only its hash is stored. Joining still needs a verified email.
 */
export const inviteLinks = pgTable('invite_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  tokenHash: text('token_hash').notNull(),
  role: text('role').$type<WorkspaceRole>().notNull(),
  /** null = any number of joins until the link expires. */
  maxUses: integer('max_uses'),
  useCount: integer('use_count').notNull().default(0),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('invite_links_token_uq').on(t.tokenHash), index('invite_links_ws_idx').on(t.workspaceId, t.createdAt)]);

/** Someone who signed up (or signed in) through an invite link; they join once their email address is verified. */
export const inviteLinkRedemptions = pgTable('invite_link_redemptions', {
  linkId: uuid('link_id').notNull().references(() => inviteLinks.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').$type<'pending' | 'accepted' | 'refused'>().notNull().default('pending'),
  createdAt: ts('created_at').notNull().defaultNow(),
  acceptedAt: ts('accepted_at'),
}, (t) => [primaryKey({ columns: [t.linkId, t.userId] })]);

/** Per-person UI preferences kept on the server (follow the person across browsers): the navigation mode. */
export const userUiPreferences = pgTable('user_ui_preferences', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  navMode: text('nav_mode').$type<NavMode>(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
