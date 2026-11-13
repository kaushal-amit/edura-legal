import {
  boolean, customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import type { Citation, QueryContext, SharePermission, WorkspaceRole } from '@edura/shared';
import { agentRuns, files, projects, users, workflows, workspaces } from './schema.js';
import { contractPartyColumns, matterPartyColumns } from './schema-phase14-p.js'; // Phase 14 — P1

// Phase 2 tables. Every table has `metadata jsonb` so modules can keep extra fields without a migration.

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

// ───────────────────────── Groups & ethical walls (Spaces agent) ─────────────────────────

export const groups = pgTable('groups', {
  id: id(),
  workspaceId: wsRef(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** SCIM externalId when the group is provisioned by an IdP. */
  externalId: text('external_id'),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('groups_ws_idx').on(t.workspaceId)]);

export const groupMembers = pgTable('group_members', {
  groupId: uuid('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.groupId, t.userId] })]);

/** Screens principals OUT of resources. An active wall overrides ownership, shares and admin rights. */
export const ethicalWalls = pgTable('ethical_walls', {
  id: id(),
  workspaceId: wsRef(),
  name: text('name').notNull(),
  reason: text('reason').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  metadata: meta(),
  createdAt: createdAt(),
});

export const ethicalWallResources = pgTable('ethical_wall_resources', {
  wallId: uuid('wall_id').notNull().references(() => ethicalWalls.id, { onDelete: 'cascade' }),
  /** 'project' | 'thread' | 'grid' | 'matter' | 'contract' | 'space' */
  resourceType: text('resource_type').notNull(),
  resourceId: uuid('resource_id').notNull(),
}, (t) => [primaryKey({ columns: [t.wallId, t.resourceType, t.resourceId] })]);

export const ethicalWallPrincipals = pgTable('ethical_wall_principals', {
  wallId: uuid('wall_id').notNull().references(() => ethicalWalls.id, { onDelete: 'cascade' }),
  principalType: text('principal_type').$type<'user' | 'group'>().notNull(),
  principalId: uuid('principal_id').notNull(),
}, (t) => [primaryKey({ columns: [t.wallId, t.principalType, t.principalId] })]);

// ───────────────────────── Spaces (Spaces agent) ─────────────────────────

export const spaces = pgTable('spaces', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** The external party (client / co-counsel) this space is shared with. */
  counterpartyName: text('counterparty_name').notNull().default(''),
  status: text('status').$type<'active' | 'archived'>().notNull().default('active'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('spaces_ws_idx').on(t.workspaceId)]);

export const spaceMembers = pgTable('space_members', {
  spaceId: uuid('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** host = internal manager; member = internal; guest = external collaborator */
  role: text('role').$type<'host' | 'space_admin' | 'member' | 'guest'>().notNull(), // Phase 8 — P: space_admin
  addedBy: uuid('added_by').references(() => users.id),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.spaceId, t.userId] })]);

/** A resource shared into a space. Two-sided approval: it becomes visible only once both sides approve. */
export const spaceResources = pgTable('space_resources', {
  id: id(),
  spaceId: uuid('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  // Phase 8 — P: + document, custom_agent, playbook, workflow
  resourceType: text('resource_type').$type<'project' | 'thread' | 'grid' | 'matter' | 'contract' | 'document' | 'custom_agent' | 'playbook' | 'workflow'>().notNull(),
  resourceId: uuid('resource_id').notNull(),
  permission: text('permission').$type<SharePermission>().notNull().default('view'),
  status: text('status').$type<'pending' | 'approved' | 'rejected' | 'revoked'>().notNull().default('pending'),
  requestedBy: uuid('requested_by').notNull().references(() => users.id),
  hostApprovedBy: uuid('host_approved_by'),
  guestApprovedBy: uuid('guest_approved_by'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('space_resources_uq').on(t.spaceId, t.resourceType, t.resourceId)]);

// ───────────────────────── Matters & tasks (Matters agent) ─────────────────────────

export interface MatterTemplateTask {
  id: string; title: string; description?: string;
  assigneeType: 'user' | 'agent' | 'client';
  /** For agent tasks: name of a system or workspace workflow to run. */
  workflowName?: string;
  reviewGate?: boolean;
  dueOffsetDays?: number;
}
export interface MatterTemplateDefinition { phases: { id: string; title: string; tasks: MatterTemplateTask[] }[] }

export const matterTemplates = pgTable('matter_templates', {
  id: id(),
  /** null => built-in system template */
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  practiceArea: text('practice_area').notNull().default('General'),
  definition: jsonb('definition').$type<MatterTemplateDefinition>().notNull(),
  metadata: meta(),
  createdAt: createdAt(),
});

export const matters = pgTable('matters', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  matterNumber: text('matter_number'),
  clientName: text('client_name').notNull().default(''),
  description: text('description').notNull().default(''),
  status: text('status').$type<'open' | 'on_hold' | 'closed'>().notNull().default('open'),
  templateId: uuid('template_id').references(() => matterTemplates.id, { onDelete: 'set null' }),
  /** Linked Vault project holding the matter's documents. */
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  ...matterPartyColumns(), // Phase 14 — P1: client party + our role
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('matters_ws_idx').on(t.workspaceId)]);

export const matterPhases = pgTable('matter_phases', {
  id: id(),
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  title: text('title').notNull(),
  status: text('status').$type<'not_started' | 'active' | 'done'>().notNull().default('not_started'),
});

export const tasks = pgTable('tasks', {
  id: id(),
  workspaceId: wsRef(),
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  phaseId: uuid('phase_id').references(() => matterPhases.id, { onDelete: 'set null' }),
  ordinal: integer('ordinal').notNull().default(0),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  status: text('status').$type<'todo' | 'in_progress' | 'in_review' | 'done' | 'blocked'>().notNull().default('todo'),
  assigneeType: text('assignee_type').$type<'user' | 'agent' | 'client'>().notNull().default('user'),
  /** For 'user' and 'client' (guest) assignees. */
  assigneeUserId: uuid('assignee_user_id').references(() => users.id, { onDelete: 'set null' }),
  /** For 'agent' assignees: the workflow to run (optional) and the run it started. */
  workflowId: uuid('workflow_id').references(() => workflows.id, { onDelete: 'set null' }),
  agentRunId: uuid('agent_run_id').references(() => agentRuns.id, { onDelete: 'set null' }),
  reviewGate: boolean('review_gate').notNull().default(false),
  reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
  reviewStatus: text('review_status').$type<'pending' | 'approved' | 'changes_requested'>(),
  dueDate: timestamp('due_date', { withTimezone: true }),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('tasks_matter_idx').on(t.matterId), index('tasks_assignee_idx').on(t.assigneeUserId)]);

/** Comments on any Phase 2 resource: 'task' | 'matter' | 'contract' | 'finding' | 'space'. */
export const comments = pgTable('comments', {
  id: id(),
  workspaceId: wsRef(),
  resourceType: text('resource_type').notNull(),
  resourceId: uuid('resource_id').notNull(),
  authorId: uuid('author_id').notNull().references(() => users.id),
  body: text('body').notNull(),
  createdAt: createdAt(),
}, (t) => [index('comments_res_idx').on(t.resourceType, t.resourceId)]);

/** In-app notifications. Create them with `notify()` from @edura/db. */
export const notifications = pgTable('notifications', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  /** In-app path, e.g. /matters/<id>?task=<id> */
  link: text('link'),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index('notifications_user_idx').on(t.userId, t.createdAt)]);

// ───────────────────────── Contract intelligence (Contracts agent) ─────────────────────────

export const playbooks = pgTable('playbooks', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  contractType: text('contract_type').notNull().default('General'),
  /** Which side the playbook protects, e.g. 'customer' | 'supplier' | 'discloser'. */
  partySide: text('party_side').notNull().default(''),
  published: boolean('published').notNull().default(false),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const playbookRules = pgTable('playbook_rules', {
  id: id(),
  playbookId: uuid('playbook_id').notNull().references(() => playbooks.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  /** Clause topic, e.g. "Limitation of liability". */
  title: text('title').notNull(),
  standardPosition: text('standard_position').notNull(),
  fallbackPositions: jsonb('fallback_positions').$type<string[]>().notNull().default([]),
  redFlags: jsonb('red_flags').$type<string[]>().notNull().default([]),
  guidance: text('guidance').notNull().default(''),
  severity: text('severity').$type<'low' | 'medium' | 'high'>().notNull().default('medium'),
  // Phase 7 — D: richer rule structure. The legacy lists above stay the source of truth for the texts and their
  // order; these add per-entry notes (merged by text, see ruleStructure() in @edura/shared playbook-p7).
  fallbacks: jsonb('fallbacks').$type<{ position: string; note: string }[]>().notNull().default([]),
  unacceptable: jsonb('unacceptable').$type<{ deviation: string; reason: string }[]>().notNull().default([]),
  absenceAcceptable: boolean('absence_acceptable').notNull().default(false),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
});

export const contracts = pgTable('contracts', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  /** Current version's file. */
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  playbookId: uuid('playbook_id').references(() => playbooks.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  counterparty: text('counterparty').notNull().default(''),
  contractType: text('contract_type').notNull().default(''),
  status: text('status').$type<'intake' | 'reviewing' | 'reviewed' | 'negotiating' | 'signed' | 'failed'>().notNull().default('intake'),
  summary: text('summary'),
  error: text('error'),
  ...contractPartyColumns(), // Phase 14 — P1: which party is ours (detected at upload, confirmed)
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('contracts_ws_idx').on(t.workspaceId)]);

export const contractVersions = pgTable('contract_versions', {
  id: id(),
  contractId: uuid('contract_id').notNull().references(() => contracts.id, { onDelete: 'cascade' }),
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  versionNumber: integer('version_number').notNull(),
  note: text('note').notNull().default(''),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('contract_versions_uq').on(t.contractId, t.versionNumber)]);

/** One playbook rule evaluated against one contract version. */
export const contractFindings = pgTable('contract_findings', {
  id: id(),
  contractId: uuid('contract_id').notNull().references(() => contracts.id, { onDelete: 'cascade' }),
  versionId: uuid('version_id').references(() => contractVersions.id, { onDelete: 'cascade' }),
  ruleId: uuid('rule_id').references(() => playbookRules.id, { onDelete: 'set null' }),
  ruleTitle: text('rule_title').notNull(),
  label: text('label').$type<'aligned' | 'needs_review' | 'deviates' | 'not_found'>(),
  status: text('status').$type<'pending' | 'running' | 'done' | 'error' | 'accepted' | 'rejected'>().notNull().default('pending'),
  clauseText: text('clause_text'),
  explanation: text('explanation'),
  /** Proposed replacement text for the clause (shown as a tracked change). */
  suggestedRedline: text('suggested_redline'),
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  error: text('error'),
  editedBy: uuid('edited_by'),
  metadata: meta(),
  updatedAt: updatedAt(),
}, (t) => [index('contract_findings_contract_idx').on(t.contractId)]);

export const obligations = pgTable('obligations', {
  id: id(),
  workspaceId: wsRef(),
  contractId: uuid('contract_id').notNull().references(() => contracts.id, { onDelete: 'cascade' }),
  party: text('party').notNull().default(''),
  description: text('description').notNull(),
  category: text('category').notNull().default('other'),
  /** ISO date when one is stated; otherwise use `timing`. */
  dueDate: text('due_date'),
  timing: text('timing').notNull().default(''),
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  status: text('status').$type<'open' | 'done' | 'waived'>().notNull().default('open'),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('obligations_contract_idx').on(t.contractId)]);

// ───────────────────────── Horizon scanning (Watch agent) ─────────────────────────

export const watchFeeds = pgTable('watch_feeds', {
  id: id(),
  /** null => built-in feed available to every workspace */
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  kind: text('kind').$type<'rss' | 'atom' | 'federal_register' | 'json'>().notNull().default('rss'),
  jurisdiction: text('jurisdiction').notNull().default(''),
  enabled: boolean('enabled').notNull().default(true),
  lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
  lastError: text('last_error'),
  metadata: meta(),
  createdAt: createdAt(),
});

export const watchItems = pgTable('watch_items', {
  id: id(),
  feedId: uuid('feed_id').notNull().references(() => watchFeeds.id, { onDelete: 'cascade' }),
  guid: text('guid').notNull(),
  title: text('title').notNull(),
  url: text('url').notNull(),
  summary: text('summary').notNull().default(''),
  content: text('content').notNull().default(''),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('watch_items_uq').on(t.feedId, t.guid), index('watch_items_pub_idx').on(t.publishedAt)]);

/** What a user wants to track; new items are scored against it. */
export const watchProfiles = pgTable('watch_profiles', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  /** Topics, clients, practice areas, jurisdictions: free text used for relevance scoring. */
  description: text('description').notNull(),
  feedIds: jsonb('feed_ids').$type<string[]>().notNull().default([]),
  digest: text('digest').$type<'off' | 'daily' | 'weekly'>().notNull().default('daily'),
  lastDigestAt: timestamp('last_digest_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
});

export const watchMatches = pgTable('watch_matches', {
  id: id(),
  profileId: uuid('profile_id').notNull().references(() => watchProfiles.id, { onDelete: 'cascade' }),
  itemId: uuid('item_id').notNull().references(() => watchItems.id, { onDelete: 'cascade' }),
  relevance: text('relevance').$type<'high' | 'medium' | 'low' | 'none'>().notNull(),
  rationale: text('rationale').notNull().default(''),
  status: text('status').$type<'new' | 'read' | 'dismissed' | 'saved'>().notNull().default('new'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('watch_matches_uq').on(t.profileId, t.itemId)]);

// ───────────────────────── Connectors & schedules (Connectors agent) ─────────────────────────

export interface ConnectorTool { name: string; description?: string; inputSchema?: Record<string, unknown> }

export const connectors = pgTable('connectors', {
  id: id(),
  workspaceId: wsRef(),
  name: text('name').notNull(),
  /** Remote MCP server over Streamable HTTP. */
  kind: text('kind').$type<'mcp_http'>().notNull().default('mcp_http'),
  url: text('url').notNull(),
  /** Authorization header value, encrypted with the workspace data key (encryptBytes). */
  authEncrypted: bytea('auth_encrypted'),
  enabled: boolean('enabled').notNull().default(true),
  /** Tool names the admin allows (empty => none). */
  allowedTools: jsonb('allowed_tools').$type<string[]>().notNull().default([]),
  /** Allowed tools that need a human confirmation before each call. */
  confirmTools: jsonb('confirm_tools').$type<string[]>().notNull().default([]),
  /** Last tools/list result. */
  toolsCache: jsonb('tools_cache').$type<ConnectorTool[]>().notNull().default([]),
  // Phase 8 — S: sha256 of each allowed tool's description + input schema when an admin approved it; a tool whose
  // current description no longer matches is blocked until re-approved. Empty `groupIds` = everyone in the workspace.
  approvedToolHashes: jsonb('approved_tool_hashes').$type<Record<string, string>>().notNull().default({}),
  groupIds: jsonb('group_ids').$type<string[]>().notNull().default([]),
  lastError: text('last_error'),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const agentSchedules = pgTable('agent_schedules', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  task: text('task').notNull(),
  context: jsonb('context').$type<QueryContext>().notNull(),
  workflowId: uuid('workflow_id').references(() => workflows.id, { onDelete: 'set null' }),
  /** 5-field cron expression, evaluated in `timezone`. */
  cron: text('cron').notNull(),
  timezone: text('timezone').notNull().default('UTC'),
  /** Execute the plan without waiting for approval. */
  autoApprove: boolean('auto_approve').notNull().default(true),
  enabled: boolean('enabled').notNull().default(true),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  lastRunId: uuid('last_run_id'),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('agent_schedules_next_idx').on(t.enabled, t.nextRunAt)]);

// ───────────────────────── SSO & SCIM (Identity agent) ─────────────────────────

export const ssoConfigs = pgTable('sso_configs', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  /** When true, password login is refused for everyone except owners. */
  enforced: boolean('enforced').notNull().default(false),
  idpEntityId: text('idp_entity_id').notNull().default(''),
  idpSsoUrl: text('idp_sso_url').notNull().default(''),
  idpCertPem: text('idp_cert_pem').notNull().default(''),
  /** Users with these email domains are routed to SSO at login. */
  emailDomains: jsonb('email_domains').$type<string[]>().notNull().default([]),
  jitProvisioning: boolean('jit_provisioning').notNull().default(true),
  defaultRole: text('default_role').$type<WorkspaceRole>().notNull().default('member'),
  metadata: meta(),
  updatedAt: updatedAt(),
});

export const scimTokens = pgTable('scim_tokens', {
  id: id(),
  workspaceId: wsRef(),
  name: text('name').notNull(),
  /** sha256 of the bearer token; the token itself is shown once. */
  tokenHash: text('token_hash').notNull(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('scim_tokens_hash_uq').on(t.tokenHash)]);
