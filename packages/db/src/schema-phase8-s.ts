import { boolean, customType, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { WorkspaceRole } from '@edura/shared';
import { users, workspaces } from './schema.js';

// Phase 8 — agent S (security and governance). Every table has `metadata jsonb`.
// connectors also gains approved_tool_hashes / group_ids (schema-phase2.ts, marked Phase 8 — S).
// Dev: migration 0008_phase8.

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});

/**
 * TOTP second factor for a local (password) account. One row per user (users are global).
 * The secret is AES-256-GCM encrypted with a key derived from MASTER_KEY_HEX; recovery codes are sha256 hashes.
 * `enabledAt` is null while an enrolment is pending (secret issued, first code not yet confirmed).
 */
export const userMfa = pgTable('user_mfa', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  secretEncrypted: bytea('secret_encrypted').notNull(),
  enabledAt: timestamp('enabled_at', { withTimezone: true }),
  /** Last accepted TOTP time step: a code is never accepted twice. */
  lastUsedStep: integer('last_used_step').notNull().default(0),
  /** sha256 hex of each unused recovery code. */
  recoveryCodes: jsonb('recovery_codes').$type<string[]>().notNull().default([]),
  metadata: meta(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Workspace sign-in policy (MFA requirement for local accounts). */
export const workspaceAuthPolicies = pgTable('workspace_auth_policies', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  requireMfa: boolean('require_mfa').notNull().default(false),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** OpenID Connect sign-in (authorisation-code flow with PKCE), alongside SAML (`sso_configs`). */
export const oidcConfigs = pgTable('oidc_configs', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  /** When true, password login is refused for everyone except owners (same rule as SAML). */
  enforced: boolean('enforced').notNull().default(false),
  /** Issuer, e.g. https://login.example.com; discovery is <issuer>/.well-known/openid-configuration unless discoveryUrl is set. */
  issuer: text('issuer').notNull().default(''),
  discoveryUrl: text('discovery_url').notNull().default(''),
  clientId: text('client_id').notNull().default(''),
  /** Client secret, encrypted with the workspace data key. Null for public clients (PKCE only). */
  clientSecretEncrypted: bytea('client_secret_encrypted'),
  scopes: text('scopes').notNull().default('openid email profile'),
  emailDomains: jsonb('email_domains').$type<string[]>().notNull().default([]),
  jitProvisioning: boolean('jit_provisioning').notNull().default(true),
  defaultRole: text('default_role').$type<WorkspaceRole>().notNull().default('member'),
  metadata: meta(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
