import { customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid, boolean } from 'drizzle-orm/pg-core';
import { users, workspaces } from './schema.js';

// Phase 7 — agent G tables. Every table has `metadata jsonb`.

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/** G1: an admin's explicit setting for one feature. No row means the feature's default applies. */
export const featureSettings = pgTable('feature_settings', {
  workspaceId: wsRef(),
  key: text('key').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  scope: text('scope').$type<'workspace' | 'groups'>().notNull().default('workspace'),
  groupIds: uuid('group_ids').array().notNull().default([]),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.key] })]);

/** G2 + G3: one row per workspace (branding and the notice banner). */
export const workspaceExperience = pgTable('workspace_experience', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  displayName: text('display_name').notNull().default(''),
  accentColor: text('accent_color').notNull().default(''),
  loginMessage: text('login_message').notNull().default(''),
  logo: bytea('logo'),
  logoType: text('logo_type'),
  logoVersion: integer('logo_version').notNull().default(0),
  noticeText: text('notice_text').notNull().default(''),
  noticeLevel: text('notice_level').$type<'info' | 'warning' | 'critical'>().notNull().default('info'),
  noticeActive: boolean('notice_active').notNull().default(false),
  /** Bumps when the notice text changes, so dismissals of the old text no longer apply. */
  noticeVersion: integer('notice_version').notNull().default(0),
  metadata: meta(),
  updatedAt: updatedAt(),
});

export const noticeDismissals = pgTable('notice_dismissals', {
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  noticeVersion: integer('notice_version').notNull(),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.noticeVersion] })]);

export interface SpaceTemplateDefinition {
  counterpartyName?: string;
  requireGuestApproval?: boolean;
  placeholders: Array<{ resourceType: 'project' | 'thread' | 'grid' | 'matter' | 'contract'; label: string; permission: 'view' | 'edit' }>;
  members: Array<{ userId: string; role: 'host' | 'member' }>;
}

/** G5 */
export const spaceTemplates = pgTable('space_templates', {
  id: id(),
  workspaceId: wsRef(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  definition: jsonb('definition').$type<SpaceTemplateDefinition>().notNull(),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('space_templates_ws_idx').on(t.workspaceId)]);
