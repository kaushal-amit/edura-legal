import { boolean, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { DetectedParty, PartyRole } from '@edura/shared';
import { users, workspaces } from './schema.js';

// Phase 14 — P1: "We act for" party context. Dev SQL: packages/db/dev/phase14-p.sql (the lead folds it into a migration).
// The matter and contract columns are declared here and spread into their tables in schema-phase2.ts, so the
// party fields live in one place.

/** matters: the client's party name as it appears in contracts (blank = the matter's client name) and its role. */
export function matterPartyColumns() {
  return {
    clientParty: text('client_party').notNull().default(''),
    ourRole: text('our_role').$type<PartyRole>(),
    ourRoleOther: text('our_role_other').notNull().default(''),
  };
}

/** Who set a contract's party: a person, or automatically from the matter / workspace default at upload. */
export type ContractPartySource = 'user' | 'matter' | 'workspace';

/** contracts: which named party in the contract is ours, the parties detected at upload and the confirm state. */
export function contractPartyColumns() {
  return {
    ourParty: text('our_party').notNull().default(''),
    ourRole: text('our_role').$type<PartyRole>(),
    ourRoleOther: text('our_role_other').notNull().default(''),
    ourPartySource: text('our_party_source').$type<ContractPartySource>(),
    ourPartyConfirmed: boolean('our_party_confirmed').notNull().default(false),
    detectedParties: jsonb('detected_parties').$type<DetectedParty[]>().notNull().default([]),
  };
}

/** Workspace default party (in-house teams: "the Company" = the legal entity name). No row = none. */
export const workspacePartyDefaults = pgTable('workspace_party_defaults', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  entityName: text('entity_name').notNull().default(''),
  ourRole: text('our_role').$type<PartyRole>(),
  ourRoleOther: text('our_role_other').notNull().default(''),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
