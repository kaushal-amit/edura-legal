-- Phase 11: security fixes (S1), job reliability indexes (J), hosted MCP server (B2), plans and billing (B1),
-- preview features / AI services / support / insights extras (B3), agent guardrails and simulation (B5).
-- Idempotent: every statement uses IF NOT EXISTS / ON CONFLICT so it is safe on a database where the dev SQL already ran.

-- ───── phase11-s ─────
-- Phase 11 — agent S1 (security fixes). Idempotent; mirrors src/schema-phase11-s.ts.
CREATE TABLE IF NOT EXISTS user_email_verifications (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email text NOT NULL,
  token_hash text,
  expires_at timestamptz,
  verified_at timestamptz,
  sent_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_email_verifications_token_uq ON user_email_verifications (token_hash) WHERE token_hash IS NOT NULL;

-- ───── phase11-j ─────
-- Phase 11 — J: indexes for job reliability sweepers and keyset-paged lists (idempotent).
-- F6 / F7: stale `running` cells (sweeper) and batched `pending` cell selection (grid runner).
create index if not exists grid_cells_running_idx on grid_cells (updated_at) where status = 'running';
create index if not exists grid_cells_pending_idx on grid_cells (grid_id, column_id) where status = 'pending';
-- F9: cells are created per range of row ordinals.
create index if not exists grid_rows_grid_ordinal_idx on grid_rows (grid_id, ordinal);
-- F15: stale agent runs (sweeper).
create index if not exists agent_runs_active_idx on agent_runs (updated_at) where status in ('planning', 'running');
-- F11 / F12: newest-first keyset paging.
create index if not exists matters_ws_updated_idx on matters (workspace_id, updated_at desc, id desc);
create index if not exists contracts_ws_updated_idx on contracts (workspace_id, updated_at desc, id desc);
create index if not exists files_project_created_idx on files (project_id, created_at desc, id desc) where deleted_at is null;
-- F11: task-assignee / reviewer visibility of matters.
create index if not exists tasks_reviewer_idx on tasks (reviewer_id);

-- ───── phase11-m ─────
-- Phase 11 — agent B2 (hosted MCP server). Idempotent; mirrors src/schema-phase11-m.ts.
CREATE TABLE IF NOT EXISTS mcp_settings (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  redirect_patterns jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mcp_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL,
  secret_hash text,
  auth_method text NOT NULL DEFAULT 'none',
  name text NOT NULL,
  redirect_uris jsonb NOT NULL DEFAULT '[]'::jsonb,
  client_uri text,
  logo_uri text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_clients_client_id_uq ON mcp_clients (client_id);

CREATE TABLE IF NOT EXISTS mcp_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_grants_ws_user_client_uq ON mcp_grants (workspace_id, user_id, client_id);
CREATE INDEX IF NOT EXISTS mcp_grants_ws_idx ON mcp_grants (workspace_id, revoked_at);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  kind text NOT NULL,
  token_hash text NOT NULL,
  resource text NOT NULL,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamptz NOT NULL,
  rotated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_tokens_hash_uq ON mcp_tokens (token_hash);
CREATE INDEX IF NOT EXISTS mcp_tokens_grant_idx ON mcp_tokens (grant_id);

-- ───── phase11-b ─────
-- Phase 11 — agent B1 (plans, entitlements, seats, credits, trials, invoices). Idempotent; mirrors src/schema-phase11-b.ts.
-- Apply: pnpm --filter @edura/db build && node packages/db/dev/apply.mjs phase11-b.sql
CREATE TABLE IF NOT EXISTS billing_plans (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  sort integer NOT NULL DEFAULT 0,
  is_public boolean NOT NULL DEFAULT true,
  contact_sales boolean NOT NULL DEFAULT false,
  is_trial boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS billing_plan_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id text NOT NULL REFERENCES billing_plans(id) ON DELETE CASCADE,
  version integer NOT NULL,
  pricing jsonb NOT NULL,
  entitlements jsonb NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS billing_plan_versions_uq ON billing_plan_versions (plan_id, version);

CREATE TABLE IF NOT EXISTS billing_addons (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  kind text NOT NULL,
  price_cents integer NOT NULL,
  recurring boolean NOT NULL DEFAULT false,
  credits integer NOT NULL DEFAULT 0,
  storage_gb integer NOT NULL DEFAULT 0,
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  plans jsonb NOT NULL DEFAULT '[]'::jsonb,
  active boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS billing_accounts (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  company_name text NOT NULL DEFAULT '',
  billing_email text NOT NULL DEFAULT '',
  address_line1 text NOT NULL DEFAULT '',
  address_line2 text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  postal_code text NOT NULL DEFAULT '',
  region text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  tax_id text NOT NULL DEFAULT '',
  tax_rate_pct numeric(5,2) NOT NULL DEFAULT 0,
  po_number text NOT NULL DEFAULT '',
  provider text NOT NULL DEFAULT 'manual',
  stripe_customer_id text,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS billing_subscriptions (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  plan_version_id uuid NOT NULL REFERENCES billing_plan_versions(id),
  mode text NOT NULL DEFAULT 'self_serve',
  status text NOT NULL DEFAULT 'active',
  interval text NOT NULL DEFAULT 'month',
  seats_full integer,
  seats_viewer integer,
  current_period_start timestamptz NOT NULL,
  current_period_end timestamptz NOT NULL,
  trial_ends_at timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  canceled_at timestamptz,
  past_due_since timestamptz,
  overage_policy text NOT NULL DEFAULT 'block',
  pending_plan_version_id uuid REFERENCES billing_plan_versions(id),
  pending_interval text,
  pending_seats_full integer,
  pending_seats_viewer integer,
  stripe_subscription_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_subscriptions_period_idx ON billing_subscriptions (current_period_end);

CREATE TABLE IF NOT EXISTS billing_subscription_addons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  addon_id text NOT NULL REFERENCES billing_addons(id),
  quantity integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  canceled_at timestamptz
);
CREATE INDEX IF NOT EXISTS billing_subscription_addons_ws_idx ON billing_subscription_addons (workspace_id);

CREATE TABLE IF NOT EXISTS billing_credit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL,
  credits numeric(14,4) NOT NULL,
  description text NOT NULL DEFAULT '',
  period_start timestamptz,
  invoice_id uuid,
  idempotency_key text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_credit_ledger_ws_idx ON billing_credit_ledger (workspace_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS billing_credit_ledger_idem_uq ON billing_credit_ledger (idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS billing_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  number text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  currency text NOT NULL DEFAULT 'usd',
  subtotal_cents integer NOT NULL DEFAULT 0,
  tax_rate_pct numeric(5,2) NOT NULL DEFAULT 0,
  tax_cents integer NOT NULL DEFAULT 0,
  total_cents integer NOT NULL DEFAULT 0,
  period_start timestamptz,
  period_end timestamptz,
  issued_at timestamptz,
  due_at timestamptz,
  paid_at timestamptz,
  voided_at timestamptz,
  provider text NOT NULL DEFAULT 'manual',
  provider_ref text,
  payment_reference text,
  bill_to jsonb,
  idempotency_key text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS billing_invoices_number_uq ON billing_invoices (number);
CREATE INDEX IF NOT EXISTS billing_invoices_ws_idx ON billing_invoices (workspace_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS billing_invoices_idem_uq ON billing_invoices (idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS billing_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invoice_id uuid REFERENCES billing_invoices(id) ON DELETE CASCADE,
  kind text NOT NULL,
  description text NOT NULL,
  quantity numeric(14,4) NOT NULL DEFAULT 1,
  unit_cents integer NOT NULL DEFAULT 0,
  amount_cents integer NOT NULL,
  period_start timestamptz,
  period_end timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_invoice_lines_inv_idx ON billing_invoice_lines (invoice_id);
CREATE INDEX IF NOT EXISTS billing_invoice_lines_ws_idx ON billing_invoice_lines (workspace_id);

CREATE TABLE IF NOT EXISTS billing_provider_events (
  provider text NOT NULL,
  event_id text NOT NULL,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

-- Seed: catalogue version 1 (mirrors DEFAULT_PLAN_CATALOGUE / DEFAULT_ADDONS in packages/shared/src/modules/billing.ts).
INSERT INTO billing_plans (id, name, description, sort, is_public, contact_sales, is_trial) VALUES ('trial', 'Trial', 'Try the workspace with a small team before choosing a plan.', 0, true, false, true) ON CONFLICT (id) DO NOTHING;
INSERT INTO billing_plan_versions (plan_id, version, pricing, entitlements, is_current) VALUES ('trial', 1, '{"currency":"usd","fullSeatMonthCents":0,"viewerSeatMonthCents":0,"annualMonths":12,"creditsBase":2000,"creditsPerFullSeat":0,"overageCentsPer100Credits":0,"trialDays":14}'::jsonb, '{"features":{"public_api":false,"dms_agent":false,"office_editing":false,"outlook_agents":false},"capabilities":{"api_access":false,"sso":false,"scim":false,"data_residency":false},"limits":{"seats_full":5,"seats_viewer":5,"storage_gb":5,"projects":10,"grid_rows":100,"agent_runs_month":50},"unlimitedCredits":false,"supportTier":"community"}'::jsonb, true) ON CONFLICT (plan_id, version) DO NOTHING;
INSERT INTO billing_plans (id, name, description, sort, is_public, contact_sales, is_trial) VALUES ('team', 'Team', 'For small legal teams getting started with AI-assisted work.', 1, true, false, false) ON CONFLICT (id) DO NOTHING;
INSERT INTO billing_plan_versions (plan_id, version, pricing, entitlements, is_current) VALUES ('team', 1, '{"currency":"usd","fullSeatMonthCents":4900,"viewerSeatMonthCents":1500,"annualMonths":10,"creditsBase":0,"creditsPerFullSeat":1500,"overageCentsPer100Credits":120,"trialDays":0}'::jsonb, '{"features":{"public_api":false,"dms_agent":false},"capabilities":{"api_access":false,"sso":false,"scim":false,"data_residency":false},"limits":{"seats_full":50,"seats_viewer":100,"storage_gb":100,"projects":200,"grid_rows":1000,"agent_runs_month":500},"unlimitedCredits":false,"supportTier":"standard"}'::jsonb, true) ON CONFLICT (plan_id, version) DO NOTHING;
INSERT INTO billing_plans (id, name, description, sort, is_public, contact_sales, is_trial) VALUES ('business', 'Business', 'For growing firms and in-house teams that need integrations and single sign-on.', 2, true, false, false) ON CONFLICT (id) DO NOTHING;
INSERT INTO billing_plan_versions (plan_id, version, pricing, entitlements, is_current) VALUES ('business', 1, '{"currency":"usd","fullSeatMonthCents":8900,"viewerSeatMonthCents":2500,"annualMonths":10,"creditsBase":0,"creditsPerFullSeat":4000,"overageCentsPer100Credits":100,"trialDays":0}'::jsonb, '{"features":{},"capabilities":{"api_access":true,"sso":true,"scim":true,"data_residency":false},"limits":{"seats_full":500,"seats_viewer":1000,"storage_gb":1000,"projects":null,"grid_rows":5000,"agent_runs_month":5000},"unlimitedCredits":false,"supportTier":"priority"}'::jsonb, true) ON CONFLICT (plan_id, version) DO NOTHING;
INSERT INTO billing_plans (id, name, description, sort, is_public, contact_sales, is_trial) VALUES ('enterprise', 'Enterprise', 'For large organisations with custom terms, data residency and dedicated support.', 3, true, true, false) ON CONFLICT (id) DO NOTHING;
INSERT INTO billing_plan_versions (plan_id, version, pricing, entitlements, is_current) VALUES ('enterprise', 1, '{"currency":"usd","fullSeatMonthCents":13900,"viewerSeatMonthCents":3500,"annualMonths":10,"creditsBase":0,"creditsPerFullSeat":0,"overageCentsPer100Credits":80,"trialDays":0}'::jsonb, '{"features":{},"capabilities":{"api_access":true,"sso":true,"scim":true,"data_residency":true},"limits":{"seats_full":null,"seats_viewer":null,"storage_gb":null,"projects":null,"grid_rows":null,"agent_runs_month":null},"unlimitedCredits":true,"supportTier":"dedicated"}'::jsonb, true) ON CONFLICT (plan_id, version) DO NOTHING;
INSERT INTO billing_addons (id, name, description, kind, price_cents, recurring, credits, storage_gb, features, capabilities, plans, sort) VALUES ('credits_5k', 'Credit pack (5,000)', '5,000 extra AI credits. They never expire while the subscription is active.', 'credits', 5000, false, 5000, 0, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 0) ON CONFLICT (id) DO NOTHING;
INSERT INTO billing_addons (id, name, description, kind, price_cents, recurring, credits, storage_gb, features, capabilities, plans, sort) VALUES ('storage_100', 'Extra storage (100 GB)', '100 GB more document storage, billed monthly.', 'storage', 2000, true, 0, 100, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1) ON CONFLICT (id) DO NOTHING;
INSERT INTO billing_addons (id, name, description, kind, price_cents, recurring, credits, storage_gb, features, capabilities, plans, sort) VALUES ('automation', 'Automation module', 'Document-system search agents, Outlook agents and Vault organisation on any paid plan.', 'module', 19900, true, 0, 0, '["dms_agent","outlook_agents","vault_organise"]'::jsonb, '[]'::jsonb, '["team"]'::jsonb, 2) ON CONFLICT (id) DO NOTHING;
INSERT INTO billing_addons (id, name, description, kind, price_cents, recurring, credits, storage_gb, features, capabilities, plans, sort) VALUES ('api_access', 'API and webhooks module', 'Programmatic access with API keys and webhooks.', 'module', 9900, true, 0, 0, '["public_api"]'::jsonb, '["api_access"]'::jsonb, '["team"]'::jsonb, 3) ON CONFLICT (id) DO NOTHING;

-- Existing workspaces keep working unchanged: Enterprise under contract terms (no seat cap, unlimited credits, no automatic invoices).
INSERT INTO billing_subscriptions (workspace_id, plan_version_id, mode, status, interval, current_period_start, current_period_end)
SELECT w.id, v.id, 'contract', 'active', 'month', date_trunc('month', now()), date_trunc('month', now()) + interval '1 month'
FROM workspaces w
CROSS JOIN (SELECT id FROM billing_plan_versions WHERE plan_id = 'enterprise' AND version = 1) v
WHERE NOT EXISTS (SELECT 1 FROM billing_subscriptions s WHERE s.workspace_id = w.id);

-- ───── phase11-p ─────
-- Phase 11 — agent B3 (preview features, AI services, support, insights extras, sensitive exports).
-- Idempotent; mirrors src/schema-phase11-p.ts.
CREATE TABLE IF NOT EXISTS preview_terms_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  terms_version text NOT NULL,
  accepted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS preview_terms_acceptances_uq ON preview_terms_acceptances (workspace_id, terms_version);

CREATE TABLE IF NOT EXISTS ai_service_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  service_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  accepted_version text,
  accepted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  accepted_at timestamptz,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_service_settings_uq ON ai_service_settings (workspace_id, service_id);

CREATE TABLE IF NOT EXISTS support_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  reference text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  subject text NOT NULL,
  description text NOT NULL,
  severity text NOT NULL,
  category text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  object_type text,
  object_id uuid,
  object_link text,
  support_tier text NOT NULL DEFAULT 'standard',
  response_due_at timestamptz,
  first_response_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS support_requests_ref_uq ON support_requests (workspace_id, reference);
CREATE INDEX IF NOT EXISTS support_requests_ws_idx ON support_requests (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS support_requests_status_idx ON support_requests (status, created_at);

CREATE TABLE IF NOT EXISTS support_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES support_requests(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  from_support boolean NOT NULL DEFAULT false,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_comments_req_idx ON support_comments (request_id, created_at);

CREATE TABLE IF NOT EXISTS saved_insight_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  name text NOT NULL,
  question text NOT NULL DEFAULT '',
  spec jsonb NOT NULL,
  schedule_weekly boolean NOT NULL DEFAULT false,
  schedule_day integer NOT NULL DEFAULT 1,
  last_run_at timestamptz,
  last_sent_at timestamptz,
  last_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saved_insight_questions_ws_idx ON saved_insight_questions (workspace_id);
CREATE INDEX IF NOT EXISTS saved_insight_questions_sched_idx ON saved_insight_questions (schedule_day) WHERE schedule_weekly;

CREATE TABLE IF NOT EXISTS export_policies (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  sensitive_export_roles text[] NOT NULL DEFAULT ARRAY['owner','admin']::text[],
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───── phase11-g ─────
-- Phase 11 — agent B5 (agent guardrails, agent simulation). Idempotent; mirrors src/schema-phase11-g.ts.
CREATE TABLE IF NOT EXISTS guardrail_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  target_id uuid,
  target_key text NOT NULL,
  config jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS guardrail_policies_uq ON guardrail_policies (workspace_id, target_type, target_key);

CREATE TABLE IF NOT EXISTS guardrail_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  plan_step_id text,
  step_title text NOT NULL DEFAULT '',
  attempt integer NOT NULL DEFAULT 1,
  status text NOT NULL,
  outcome text NOT NULL,
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guardrail_checks_run_idx ON guardrail_checks (run_id, created_at);
CREATE INDEX IF NOT EXISTS guardrail_checks_ws_idx ON guardrail_checks (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS agent_test_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  cases jsonb NOT NULL DEFAULT '[]'::jsonb,
  pass_score integer NOT NULL DEFAULT 3,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_test_sets_target_idx ON agent_test_sets (workspace_id, target_type, target_id);

CREATE TABLE IF NOT EXISTS simulation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  test_set_id uuid NOT NULL REFERENCES agent_test_sets(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  versions jsonb NOT NULL DEFAULT '[]'::jsonb,
  cases jsonb NOT NULL DEFAULT '[]'::jsonb,
  pass_score integer NOT NULL DEFAULT 3,
  contexts jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued',
  summary jsonb NOT NULL DEFAULT '{"versions":[],"credits":0,"costUsd":0}'::jsonb,
  error text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
ALTER TABLE simulation_runs ADD COLUMN IF NOT EXISTS contexts jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS simulation_runs_set_idx ON simulation_runs (test_set_id, created_at);
CREATE INDEX IF NOT EXISTS simulation_runs_status_idx ON simulation_runs (status, created_at);

CREATE TABLE IF NOT EXISTS simulation_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  simulation_run_id uuid NOT NULL REFERENCES simulation_runs(id) ON DELETE CASCADE,
  case_id text NOT NULL,
  case_name text NOT NULL DEFAULT '',
  version integer NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  agent_run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  passed boolean,
  score real,
  guardrail_status text NOT NULL DEFAULT 'none',
  guardrails jsonb NOT NULL DEFAULT '[]'::jsonb,
  judge jsonb,
  side_effects jsonb NOT NULL DEFAULT '[]'::jsonb,
  output_excerpt text NOT NULL DEFAULT '',
  credits real NOT NULL DEFAULT 0,
  duration_ms integer,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS simulation_results_uq ON simulation_results (simulation_run_id, case_id, version);
