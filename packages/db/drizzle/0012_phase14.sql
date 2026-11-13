-- Phase 14: "We act for" party context (P1), the matter as hub, one Drafts list and client-email mode (M),
-- case-law connection per workspace and review-grid risk flags (P3). Idempotent (IF NOT EXISTS), safe where the dev SQL already ran.

-- ───── phase14-p ─────
-- Phase 14 — P1: "We act for" party context (idempotent). Apply with: node packages/db/dev/apply.mjs phase14-p.sql
ALTER TABLE matters ADD COLUMN IF NOT EXISTS client_party text NOT NULL DEFAULT '';
ALTER TABLE matters ADD COLUMN IF NOT EXISTS our_role text;
ALTER TABLE matters ADD COLUMN IF NOT EXISTS our_role_other text NOT NULL DEFAULT '';

ALTER TABLE contracts ADD COLUMN IF NOT EXISTS our_party text NOT NULL DEFAULT '';
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS our_role text;
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS our_role_other text NOT NULL DEFAULT '';
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS our_party_source text;
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS our_party_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS detected_parties jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS workspace_party_defaults (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_name text NOT NULL DEFAULT '',
  our_role text,
  our_role_other text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───── phase14-m ─────
-- Phase 14 — M: matter hub links, client-email drafts, email sign-off (idempotent dev SQL).
--   pnpm --filter @edura/db build && node packages/db/dev/apply.mjs phase14-m.sql

CREATE TABLE IF NOT EXISTS matter_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  matter_id uuid NOT NULL REFERENCES matters(id) ON DELETE CASCADE,
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  linked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS matter_links_uq ON matter_links (matter_id, resource_type, resource_id);
CREATE INDEX IF NOT EXISTS matter_links_resource_idx ON matter_links (workspace_id, resource_type, resource_id);

CREATE TABLE IF NOT EXISTS client_email_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  matter_id uuid REFERENCES matters(id) ON DELETE SET NULL,
  source_kind text NOT NULL,
  source_id text NOT NULL DEFAULT '',
  to_address text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'created',
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS client_email_drafts_user_idx ON client_email_drafts (workspace_id, user_id, status);

CREATE TABLE IF NOT EXISTS user_email_profiles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sign_off text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, workspace_id)
);

-- ───── phase14-c ─────
-- Phase 14 — P3: case-law source credentials per workspace, review-grid risk rules and AI risk assessments.
-- Idempotent: node packages/db/dev/apply.mjs phase14-c.sql

CREATE TABLE IF NOT EXISTS workspace_source_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_id text NOT NULL,
  secret_enc bytea NOT NULL,
  hint text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'untested',
  last_tested_at timestamptz,
  last_test_message text,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_source_credentials_uq ON workspace_source_credentials (workspace_id, source_id);

CREATE TABLE IF NOT EXISTS grid_column_risk_rules (
  column_id uuid PRIMARY KEY REFERENCES grid_columns(id) ON DELETE CASCADE,
  grid_id uuid NOT NULL REFERENCES grids(id) ON DELETE CASCADE,
  rule jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS grid_column_risk_rules_grid_idx ON grid_column_risk_rules (grid_id);

CREATE TABLE IF NOT EXISTS grid_cell_risks (
  cell_id uuid PRIMARY KEY REFERENCES grid_cells(id) ON DELETE CASCADE,
  grid_id uuid NOT NULL REFERENCES grids(id) ON DELETE CASCADE,
  column_id uuid NOT NULL REFERENCES grid_columns(id) ON DELETE CASCADE,
  level text NOT NULL,
  reason text NOT NULL DEFAULT '',
  value_hash text NOT NULL,
  rule_hash text NOT NULL,
  model text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS grid_cell_risks_grid_idx ON grid_cell_risks (grid_id);
