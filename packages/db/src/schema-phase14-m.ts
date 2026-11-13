import { index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { ClientEmailDeliveryStatus, ClientEmailSourceKind, MatterLinkSource, MatterLinkType } from '@edura/shared';
import { users, workspaces } from './schema.js';
import { matters } from './schema-phase2.js';

// Phase 14 — M: the matter as hub (links from a matter to existing work), client-email drafts and the email sign-off.
// Dev SQL: packages/db/dev/phase14-m.sql (the lead folds it into a migration).
//
// A link is a pointer only: it never grants access. Every read filters linked items through the item's own access
// rule (and ethical walls), so a matter never reveals an item the caller cannot open directly.

const ts = (name: string) => timestamp(name, { withTimezone: true });
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/** One item (contract, thread, draft, document, grid, chronology, research run, Vault project) linked to a matter. */
export const matterLinks = pgTable('matter_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  resourceType: text('resource_type').$type<MatterLinkType>().notNull(),
  /** No foreign key (the item lives in one of several tables); rows whose item is gone are skipped on read. */
  resourceId: uuid('resource_id').notNull(),
  linkedBy: uuid('linked_by').references(() => users.id, { onDelete: 'set null' }),
  /** 'auto': created from inside the matter (new thread, grid, draft…); 'manual': linked with a picker. */
  source: text('source').$type<MatterLinkSource>().notNull().default('manual'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('matter_links_uq').on(t.matterId, t.resourceType, t.resourceId),
  index('matter_links_resource_idx').on(t.workspaceId, t.resourceType, t.resourceId),
]);

/** A client-ready email produced by "Draft client email", kept so the Outlook add-in can pick it up. */
export const clientEmailDrafts = pgTable('client_email_drafts', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  sourceKind: text('source_kind').$type<ClientEmailSourceKind>().notNull(),
  sourceId: text('source_id').notNull().default(''),
  toAddress: text('to_address').notNull().default(''),
  subject: text('subject').notNull().default(''),
  body: text('body').notNull().default(''),
  /** 'created' (generated only), 'pending' (waiting in the Outlook add-in), 'delivered' (inserted into an Outlook draft), 'dismissed'. */
  status: text('status').$type<ClientEmailDeliveryStatus>().notNull().default('created'),
  createdAt: ts('created_at').notNull().defaultNow(),
  deliveredAt: ts('delivered_at'),
}, (t) => [index('client_email_drafts_user_idx').on(t.workspaceId, t.userId, t.status)]);

/** Per user and workspace: the sign-off appended to client emails ("Kind regards,\nJane Doe\nPartner"). */
export const userEmailProfiles = pgTable('user_email_profiles', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: wsRef(),
  signOff: text('sign_off').notNull().default(''),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.workspaceId] })]);
