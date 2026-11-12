import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users, workspaces } from './schema.js';

// Phase 11 — agent B2: hosted MCP server (OAuth 2.1 clients, grants and tokens). Tokens are stored as sha256 hashes;
// authorization codes live in Redis for five minutes.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});

/** Per-workspace switch and the client redirect URI patterns admins allow (empty = any https / loopback URI). */
export const mcpSettings = pgTable('mcp_settings', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  redirectPatterns: jsonb('redirect_patterns').$type<string[]>().notNull().default([]),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Clients registered through dynamic client registration (RFC 7591). Not tied to a workspace until a user approves one. */
export const mcpClients = pgTable('mcp_clients', {
  id: id(),
  /** Public identifier sent by the client (`mcpc_…`). */
  clientId: text('client_id').notNull(),
  /** sha256 of the client secret for confidential clients; null for public (PKCE-only) clients. */
  secretHash: text('secret_hash'),
  authMethod: text('auth_method').$type<'none' | 'client_secret_post' | 'client_secret_basic'>().notNull().default('none'),
  name: text('name').notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull().default([]),
  clientUri: text('client_uri'),
  logoUri: text('logo_uri'),
  metadata: meta(),
  createdAt: createdAt(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
}, (t) => [uniqueIndex('mcp_clients_client_id_uq').on(t.clientId)]);

/** A user's approval of a client in one workspace. Revoking it deletes its tokens. */
export const mcpGrants = pgTable('mcp_grants', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull().references(() => mcpClients.id, { onDelete: 'cascade' }),
  scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
  createdAt: createdAt(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: uuid('revoked_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
}, (t) => [
  uniqueIndex('mcp_grants_ws_user_client_uq').on(t.workspaceId, t.userId, t.clientId),
  index('mcp_grants_ws_idx').on(t.workspaceId, t.revokedAt),
]);

/** Access and refresh tokens (sha256 at rest). A refresh token is single-use: `rotatedAt` marks it spent. */
export const mcpTokens = pgTable('mcp_tokens', {
  id: id(),
  grantId: uuid('grant_id').notNull().references(() => mcpGrants.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'access' | 'refresh'>().notNull(),
  tokenHash: text('token_hash').notNull(),
  /** The protected resource (audience) the token was issued for. */
  resource: text('resource').notNull(),
  scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  rotatedAt: timestamp('rotated_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('mcp_tokens_hash_uq').on(t.tokenHash),
  index('mcp_tokens_grant_idx').on(t.grantId),
]);
