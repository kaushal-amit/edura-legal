CREATE TABLE IF NOT EXISTS "change_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"kind" text DEFAULT 'edit' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"base_version" integer NOT NULL,
	"based_on" uuid,
	"proposed" jsonb NOT NULL,
	"diff" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"recommendations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "export_preferences" (
	"workspace_id" uuid NOT NULL,
	"owner_key" text NOT NULL,
	"formatting" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"template_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "export_preferences_workspace_id_owner_key_pk" PRIMARY KEY("workspace_id","owner_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "export_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"file_id" uuid NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "file_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"root_file_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"parent_file_id" uuid,
	"version" integer NOT NULL,
	"operation" text DEFAULT 'edit' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "office_edits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"file_sha256" text NOT NULL,
	"format" text NOT NULL,
	"instructions" text NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"result_file_id" uuid,
	"origin" text DEFAULT 'assist' NOT NULL,
	"error" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "assist_suggestion_uses" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" text NOT NULL,
	"uses" integer DEFAULT 1 NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "assist_suggestion_uses_workspace_id_user_id_kind_ref_id_pk" PRIMARY KEY("workspace_id","user_id","kind","ref_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dms_agent_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"thread_id" uuid,
	"connection_id" uuid NOT NULL,
	"queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'review' NOT NULL,
	"imported_file_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "library_resource_tags" (
	"workspace_id" uuid NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"practice_areas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_resource_tags_resource_type_resource_id_pk" PRIMARY KEY("resource_type","resource_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "library_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"format" text NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"practice_areas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vault_organise_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"instruction" text NOT NULL,
	"operations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"result" jsonb,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "web_domain_prefs" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"preferred_domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"blocked_domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "matter_fact_dependents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"matter_id" uuid NOT NULL,
	"kind" text DEFAULT 'chronology_draft' NOT NULL,
	"resource_type" text DEFAULT 'chronology' NOT NULL,
	"resource_id" uuid NOT NULL,
	"sub_id" text DEFAULT '' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"outdated" boolean DEFAULT false NOT NULL,
	"outdated_reason" text,
	"outdated_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "matter_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"matter_id" uuid NOT NULL,
	"dedupe_key" text NOT NULL,
	"date_start" timestamp with time zone,
	"date_text" text DEFAULT '' NOT NULL,
	"description" text NOT NULL,
	"significance" text DEFAULT 'relevant' NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"fact_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"chronology_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"change_version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organisation_context_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organisation_contexts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"title" text DEFAULT 'Organisation context' NOT NULL,
	"sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "playbook_interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "watch_gap_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"project_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"ran_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_preferences" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"types" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"digest" boolean DEFAULT false NOT NULL,
	"last_digest_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_preferences_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_profile_attrs" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"job_title" text DEFAULT '' NOT NULL,
	"practice_area" text DEFAULT '' NOT NULL,
	"department" text DEFAULT '' NOT NULL,
	"source" text DEFAULT 'scim' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_profile_attrs_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "space_guest_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"space_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"external_domain" text NOT NULL,
	"created_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oidc_configs" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enforced" boolean DEFAULT false NOT NULL,
	"issuer" text DEFAULT '' NOT NULL,
	"discovery_url" text DEFAULT '' NOT NULL,
	"client_id" text DEFAULT '' NOT NULL,
	"client_secret_encrypted" "bytea",
	"scopes" text DEFAULT 'openid email profile' NOT NULL,
	"email_domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"jit_provisioning" boolean DEFAULT true NOT NULL,
	"default_role" text DEFAULT 'member' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_mfa" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"secret_encrypted" "bytea" NOT NULL,
	"enabled_at" timestamp with time zone,
	"last_used_step" integer DEFAULT 0 NOT NULL,
	"recovery_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_auth_policies" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"require_mfa" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "grids" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shares" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "library_items" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'prompt' NOT NULL;--> statement-breakpoint
ALTER TABLE "library_items" ADD COLUMN IF NOT EXISTS "practice_areas" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shares" ADD COLUMN IF NOT EXISTS "principal_type" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "shares" ADD COLUMN IF NOT EXISTS "principal_id" uuid;--> statement-breakpoint
ALTER TABLE "shares" ADD COLUMN IF NOT EXISTS "level" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN IF NOT EXISTS "matter_id" uuid;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN IF NOT EXISTS "client_matter_id" uuid;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN IF NOT EXISTS "approved_tool_hashes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN IF NOT EXISTS "group_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'change_proposals_workspace_id_workspaces_id_fk') THEN ALTER TABLE "change_proposals" ADD CONSTRAINT "change_proposals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'change_proposals_user_id_users_id_fk') THEN ALTER TABLE "change_proposals" ADD CONSTRAINT "change_proposals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'export_preferences_workspace_id_workspaces_id_fk') THEN ALTER TABLE "export_preferences" ADD CONSTRAINT "export_preferences_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'export_templates_workspace_id_workspaces_id_fk') THEN ALTER TABLE "export_templates" ADD CONSTRAINT "export_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'export_templates_owner_id_users_id_fk') THEN ALTER TABLE "export_templates" ADD CONSTRAINT "export_templates_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'export_templates_file_id_files_id_fk') THEN ALTER TABLE "export_templates" ADD CONSTRAINT "export_templates_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_versions_workspace_id_workspaces_id_fk') THEN ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_versions_root_file_id_files_id_fk') THEN ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_root_file_id_files_id_fk" FOREIGN KEY ("root_file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_versions_file_id_files_id_fk') THEN ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_versions_parent_file_id_files_id_fk') THEN ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_parent_file_id_files_id_fk" FOREIGN KEY ("parent_file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_versions_created_by_users_id_fk') THEN ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_edits_workspace_id_workspaces_id_fk') THEN ALTER TABLE "office_edits" ADD CONSTRAINT "office_edits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_edits_user_id_users_id_fk') THEN ALTER TABLE "office_edits" ADD CONSTRAINT "office_edits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_edits_file_id_files_id_fk') THEN ALTER TABLE "office_edits" ADD CONSTRAINT "office_edits_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_edits_result_file_id_files_id_fk') THEN ALTER TABLE "office_edits" ADD CONSTRAINT "office_edits_result_file_id_files_id_fk" FOREIGN KEY ("result_file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assist_suggestion_uses_workspace_id_workspaces_id_fk') THEN ALTER TABLE "assist_suggestion_uses" ADD CONSTRAINT "assist_suggestion_uses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assist_suggestion_uses_user_id_users_id_fk') THEN ALTER TABLE "assist_suggestion_uses" ADD CONSTRAINT "assist_suggestion_uses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dms_agent_searches_workspace_id_workspaces_id_fk') THEN ALTER TABLE "dms_agent_searches" ADD CONSTRAINT "dms_agent_searches_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dms_agent_searches_user_id_users_id_fk') THEN ALTER TABLE "dms_agent_searches" ADD CONSTRAINT "dms_agent_searches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dms_agent_searches_thread_id_threads_id_fk') THEN ALTER TABLE "dms_agent_searches" ADD CONSTRAINT "dms_agent_searches_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dms_agent_searches_connection_id_dms_connections_id_fk') THEN ALTER TABLE "dms_agent_searches" ADD CONSTRAINT "dms_agent_searches_connection_id_dms_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."dms_connections"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_resource_tags_workspace_id_workspaces_id_fk') THEN ALTER TABLE "library_resource_tags" ADD CONSTRAINT "library_resource_tags_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_templates_workspace_id_workspaces_id_fk') THEN ALTER TABLE "library_templates" ADD CONSTRAINT "library_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_templates_owner_id_users_id_fk') THEN ALTER TABLE "library_templates" ADD CONSTRAINT "library_templates_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vault_organise_plans_workspace_id_workspaces_id_fk') THEN ALTER TABLE "vault_organise_plans" ADD CONSTRAINT "vault_organise_plans_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vault_organise_plans_project_id_projects_id_fk') THEN ALTER TABLE "vault_organise_plans" ADD CONSTRAINT "vault_organise_plans_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vault_organise_plans_user_id_users_id_fk') THEN ALTER TABLE "vault_organise_plans" ADD CONSTRAINT "vault_organise_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_domain_prefs_workspace_id_workspaces_id_fk') THEN ALTER TABLE "web_domain_prefs" ADD CONSTRAINT "web_domain_prefs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matter_fact_dependents_workspace_id_workspaces_id_fk') THEN ALTER TABLE "matter_fact_dependents" ADD CONSTRAINT "matter_fact_dependents_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matter_fact_dependents_matter_id_matters_id_fk') THEN ALTER TABLE "matter_fact_dependents" ADD CONSTRAINT "matter_fact_dependents_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matter_facts_workspace_id_workspaces_id_fk') THEN ALTER TABLE "matter_facts" ADD CONSTRAINT "matter_facts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matter_facts_matter_id_matters_id_fk') THEN ALTER TABLE "matter_facts" ADD CONSTRAINT "matter_facts_matter_id_matters_id_fk" FOREIGN KEY ("matter_id") REFERENCES "public"."matters"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organisation_context_versions_workspace_id_workspaces_id_fk') THEN ALTER TABLE "organisation_context_versions" ADD CONSTRAINT "organisation_context_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organisation_context_versions_created_by_users_id_fk') THEN ALTER TABLE "organisation_context_versions" ADD CONSTRAINT "organisation_context_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organisation_contexts_workspace_id_workspaces_id_fk') THEN ALTER TABLE "organisation_contexts" ADD CONSTRAINT "organisation_contexts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organisation_contexts_updated_by_users_id_fk') THEN ALTER TABLE "organisation_contexts" ADD CONSTRAINT "organisation_contexts_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_interviews_workspace_id_workspaces_id_fk') THEN ALTER TABLE "playbook_interviews" ADD CONSTRAINT "playbook_interviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_interviews_user_id_users_id_fk') THEN ALTER TABLE "playbook_interviews" ADD CONSTRAINT "playbook_interviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'watch_gap_findings_workspace_id_workspaces_id_fk') THEN ALTER TABLE "watch_gap_findings" ADD CONSTRAINT "watch_gap_findings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_preferences_workspace_id_workspaces_id_fk') THEN ALTER TABLE "email_preferences" ADD CONSTRAINT "email_preferences_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_preferences_user_id_users_id_fk') THEN ALTER TABLE "email_preferences" ADD CONSTRAINT "email_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_profile_attrs_workspace_id_workspaces_id_fk') THEN ALTER TABLE "user_profile_attrs" ADD CONSTRAINT "user_profile_attrs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_profile_attrs_user_id_users_id_fk') THEN ALTER TABLE "user_profile_attrs" ADD CONSTRAINT "user_profile_attrs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'space_guest_groups_workspace_id_workspaces_id_fk') THEN ALTER TABLE "space_guest_groups" ADD CONSTRAINT "space_guest_groups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'space_guest_groups_space_id_spaces_id_fk') THEN ALTER TABLE "space_guest_groups" ADD CONSTRAINT "space_guest_groups_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'space_guest_groups_group_id_groups_id_fk') THEN ALTER TABLE "space_guest_groups" ADD CONSTRAINT "space_guest_groups_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'space_guest_groups_created_by_users_id_fk') THEN ALTER TABLE "space_guest_groups" ADD CONSTRAINT "space_guest_groups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'oidc_configs_workspace_id_workspaces_id_fk') THEN ALTER TABLE "oidc_configs" ADD CONSTRAINT "oidc_configs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_mfa_user_id_users_id_fk') THEN ALTER TABLE "user_mfa" ADD CONSTRAINT "user_mfa_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspace_auth_policies_workspace_id_workspaces_id_fk') THEN ALTER TABLE "workspace_auth_policies" ADD CONSTRAINT "workspace_auth_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspace_auth_policies_updated_by_users_id_fk') THEN ALTER TABLE "workspace_auth_policies" ADD CONSTRAINT "workspace_auth_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_proposals_resource_idx" ON "change_proposals" USING btree ("resource_type","resource_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_templates_ws_idx" ON "export_templates" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "file_versions_file_uq" ON "file_versions" USING btree ("file_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "file_versions_root_version_uq" ON "file_versions" USING btree ("root_file_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_versions_root_idx" ON "file_versions" USING btree ("root_file_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_edits_file_idx" ON "office_edits" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_edits_ws_user_idx" ON "office_edits" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dms_agent_searches_thread_idx" ON "dms_agent_searches" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "library_resource_tags_ws_idx" ON "library_resource_tags" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "library_templates_ws_idx" ON "library_templates" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "library_templates_key_uq" ON "library_templates" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vault_organise_plans_project_idx" ON "vault_organise_plans" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "matter_fact_dependents_matter_idx" ON "matter_fact_dependents" USING btree ("matter_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "matter_fact_dependents_res_uq" ON "matter_fact_dependents" USING btree ("resource_id","sub_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "matter_facts_key_uq" ON "matter_facts" USING btree ("matter_id","dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "matter_facts_matter_idx" ON "matter_facts" USING btree ("matter_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organisation_context_versions_uq" ON "organisation_context_versions" USING btree ("workspace_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organisation_contexts_ws_uq" ON "organisation_contexts" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "playbook_interviews_session_idx" ON "playbook_interviews" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "watch_gap_findings_match_uq" ON "watch_gap_findings" USING btree ("match_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "watch_gap_findings_item_idx" ON "watch_gap_findings" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_profile_attrs_pa_idx" ON "user_profile_attrs" USING btree ("workspace_id","practice_area");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "space_guest_groups_uq" ON "space_guest_groups" USING btree ("space_id","group_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "space_guest_groups_group_idx" ON "space_guest_groups" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shares_principal_uq" ON "shares" USING btree ("resource_type","resource_id","principal_type","principal_id");--> statement-breakpoint
-- Phase 8 P: every existing share is a user grant; principal_id mirrors user_id for user rows.
update shares set principal_type = 'user', principal_id = user_id where principal_id is null and user_id is not null;
--> statement-breakpoint
create or replace function shares_sync_principal() returns trigger language plpgsql as $fn$
begin
  if new.principal_type is null then new.principal_type := 'user'; end if;
  if new.principal_type = 'user' then
    if new.user_id is null then new.user_id := new.principal_id; end if;
    new.principal_id := new.user_id;
  else
    new.user_id := null;
  end if;
  return new;
end $fn$;
--> statement-breakpoint
drop trigger if exists shares_sync_principal_trg on shares;
--> statement-breakpoint
create trigger shares_sync_principal_trg before insert or update on shares for each row execute function shares_sync_principal();
--> statement-breakpoint
do $do$ begin
  alter table shares add constraint shares_principal_type_ck check (principal_type in ('user', 'group', 'workspace'));
exception when duplicate_object then null; end $do$;
--> statement-breakpoint
do $do$ begin
  alter table shares add constraint shares_principal_user_ck
    check ((principal_type = 'user' and user_id is not null and user_id = principal_id) or (principal_type <> 'user' and user_id is null and principal_id is not null));
exception when duplicate_object then null; end $do$;
--> statement-breakpoint
create index if not exists shares_principal_idx on shares (principal_type, principal_id);
--> statement-breakpoint
-- A deleted group takes its share grants with it (principal_id is polymorphic, so there is no foreign key).
create or replace function shares_drop_group_grants() returns trigger language plpgsql as $fn$
begin
  delete from shares where principal_type = 'group' and principal_id = old.id;
  return old;
end $fn$;
--> statement-breakpoint
drop trigger if exists groups_drop_share_grants_trg on groups;
--> statement-breakpoint
create trigger groups_drop_share_grants_trg after delete on groups for each row execute function shares_drop_group_grants();
--> statement-breakpoint
-- Phase 8 M: cost attribution look-ups by matter and client matter.
create index if not exists usage_ws_matter_idx on usage_events (workspace_id, matter_id) where matter_id is not null;
--> statement-breakpoint
create index if not exists usage_ws_cm_idx on usage_events (workspace_id, client_matter_id) where client_matter_id is not null;
