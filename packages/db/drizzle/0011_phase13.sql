-- Phase 13: guided activation and starter packs (A1), answer feedback / value / adoption analytics (V1),
-- Ask Legal business self-service (L1). Idempotent (IF NOT EXISTS), safe where the dev SQL already ran.

-- ───── phase13-a ─────
-- Phase 13 — A1: guided activation, starter packs, workflow pins, Academy progress. Idempotent.
--   pnpm --filter @edura/db build && node packages/db/dev/apply.mjs phase13-a.sql

CREATE TABLE IF NOT EXISTS activation_checklists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_key text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  profile text NOT NULL DEFAULT 'in_house',
  dismissed_at timestamptz,
  dismissed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS activation_checklists_uq ON activation_checklists (workspace_id, scope_key);

CREATE TABLE IF NOT EXISTS activation_step_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_key text NOT NULL,
  step_id text NOT NULL,
  completed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS activation_steps_uq ON activation_step_completions (workspace_id, scope_key, step_id);
CREATE INDEX IF NOT EXISTS activation_steps_step_idx ON activation_step_completions (step_id, completed_at);

CREATE TABLE IF NOT EXISTS starter_pack_loads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  pack text NOT NULL,
  status text NOT NULL DEFAULT 'loading',
  loaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS starter_pack_loads_uq ON starter_pack_loads (workspace_id, pack);

CREATE TABLE IF NOT EXISTS sample_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  pack text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sample_resources_uq ON sample_resources (workspace_id, resource_type, resource_id);
CREATE INDEX IF NOT EXISTS sample_resources_pack_idx ON sample_resources (workspace_id, pack);

CREATE TABLE IF NOT EXISTS workflow_pins (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  pinned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, workflow_id)
);

CREATE TABLE IF NOT EXISTS academy_progress (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lesson_id text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, lesson_id)
);

-- First-run organisation type, invite links, per-person UI preferences (added with the persona walkthrough scope).
ALTER TABLE activation_checklists ADD COLUMN IF NOT EXISTS org_type text;

CREATE TABLE IF NOT EXISTS invite_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  role text NOT NULL,
  max_uses integer,
  use_count integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS invite_links_token_uq ON invite_links (token_hash);
CREATE INDEX IF NOT EXISTS invite_links_ws_idx ON invite_links (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS invite_link_redemptions (
  link_id uuid NOT NULL REFERENCES invite_links(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  PRIMARY KEY (link_id, user_id)
);

CREATE TABLE IF NOT EXISTS user_ui_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  nav_mode text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───── phase13-v ─────
-- Phase 13 — V: answer feedback, value assumptions, adoption rollup. Idempotent (safe to re-run).
--   pnpm --filter @edura/db build && node packages/db/dev/apply.mjs phase13-v.sql

CREATE TABLE IF NOT EXISTS answer_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  scope_id uuid,
  feature text NOT NULL,
  rating text NOT NULL,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  comment text NOT NULL DEFAULT '',
  model text,
  prompt_version text,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  eval_case_id uuid REFERENCES eval_cases(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS answer_feedback_uq ON answer_feedback (resource_type, resource_id, user_id);
CREATE INDEX IF NOT EXISTS answer_feedback_ws_idx ON answer_feedback (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS answer_feedback_scope_idx ON answer_feedback (scope_id, user_id);

CREATE TABLE IF NOT EXISTS value_assumptions (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  settings jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS adoption_user_days (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL,
  actions integer NOT NULL DEFAULT 0,
  llm_calls integer NOT NULL DEFAULT 0,
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (workspace_id, user_id, day)
);
CREATE INDEX IF NOT EXISTS adoption_user_days_day_idx ON adoption_user_days (workspace_id, day);

CREATE TABLE IF NOT EXISTS adoption_milestones (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  milestone text NOT NULL,
  reached_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, user_id, milestone)
);

CREATE TABLE IF NOT EXISTS adoption_daily (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day date NOT NULL,
  metrics jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, day)
);

-- ───── phase13-l ─────
-- Phase 13 — L1: Ask Legal (business self-service). Idempotent; apply with:
--   pnpm --filter @edura/db build && node packages/db/dev/apply.mjs phase13-l.sql

CREATE TABLE IF NOT EXISTS ask_legal_configs (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ask_legal_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  template text NOT NULL DEFAULT 'policy',
  status text NOT NULL,
  question text NOT NULL,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  topic text NOT NULL DEFAULT 'other',
  answer text,
  draft text,
  citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  coverage real,
  confidence text,
  reason text,
  matched_rule jsonb,
  evidence jsonb,
  intake_request_id uuid REFERENCES intake_requests(id) ON DELETE SET NULL,
  helpful boolean,
  feedback_comment text,
  feedback_at timestamptz,
  promoted_file_id uuid,
  promoted_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ask_legal_questions_ws_idx ON ask_legal_questions (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS ask_legal_questions_user_idx ON ask_legal_questions (workspace_id, user_id, created_at);
CREATE INDEX IF NOT EXISTS ask_legal_questions_request_idx ON ask_legal_questions (intake_request_id);
