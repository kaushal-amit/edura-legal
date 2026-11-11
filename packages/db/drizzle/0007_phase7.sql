CREATE TABLE IF NOT EXISTS "assist_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"allowed_models" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"web_search_notice" boolean DEFAULT true NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_filters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"name" text NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "thread_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"layout" text DEFAULT 'document' NOT NULL,
	"email" jsonb DEFAULT '{"to":"","cc":"","subject":""}'::jsonb NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"source_message_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "translations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_name" text NOT NULL,
	"source_file_id" uuid,
	"source_language" text,
	"target_language" text NOT NULL,
	"result_text" text,
	"output_file_id" uuid,
	"saved_file_id" uuid,
	"paragraphs" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "writing_styles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"instructions" text NOT NULL,
	"example_text" text,
	"scope" text DEFAULT 'personal' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_action_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"grid_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"instruction" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"operations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"results" jsonb,
	"applied_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_cell_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grid_id" uuid NOT NULL,
	"cell_id" uuid NOT NULL,
	"parent_id" uuid,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_cell_marks" (
	"cell_id" uuid PRIMARY KEY NOT NULL,
	"grid_id" uuid NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"locked" boolean DEFAULT false NOT NULL,
	"locked_by" uuid,
	"locked_at" timestamp with time zone,
	"flag" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_column_configs" (
	"column_id" uuid PRIMARY KEY NOT NULL,
	"grid_id" uuid NOT NULL,
	"depends_on" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"grid_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"format" text NOT NULL,
	"snippets" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"file_name" text NOT NULL,
	"data" "bytea",
	"size_bytes" integer,
	"error" text,
	"expires_at" timestamp with time zone NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_row_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grid_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_row_meta" (
	"row_id" uuid PRIMARY KEY NOT NULL,
	"grid_id" uuid NOT NULL,
	"assignee_id" uuid,
	"starred" boolean DEFAULT false NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_settings" (
	"grid_id" uuid PRIMARY KEY NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "grid_stars" (
	"grid_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grid_stars_grid_id_user_id_pk" PRIMARY KEY("grid_id","user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "admin_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requested_by" uuid,
	"kind" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"storage_key" text,
	"row_count" integer,
	"size_bytes" integer,
	"error" text,
	"expires_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_matter_acks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"client_matter_id" uuid NOT NULL,
	"policy_version" integer NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_matter_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"client_matter_id" uuid NOT NULL,
	"tagged_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_matters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"client_number" text NOT NULL,
	"matter_number" text NOT NULL,
	"client_name" text DEFAULT '' NOT NULL,
	"matter_name" text DEFAULT '' NOT NULL,
	"policy_text" text,
	"active" boolean DEFAULT true NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "governance_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"require_client_matter" boolean DEFAULT false NOT NULL,
	"require_ack" boolean DEFAULT false NOT NULL,
	"policy_text" text DEFAULT '' NOT NULL,
	"policy_version" integer DEFAULT 1 NOT NULL,
	"recycle_days" integer DEFAULT 30 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_controls" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"restrict_viewers" boolean DEFAULT false NOT NULL,
	"retention_days" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "playbook_builder_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"playbook_id" uuid,
	"name" text DEFAULT 'New playbook' NOT NULL,
	"contract_type" text DEFAULT 'General' NOT NULL,
	"party_side" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'drafting' NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"draft" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"test" jsonb,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "playbook_members" (
	"playbook_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"added_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playbook_members_playbook_id_user_id_pk" PRIMARY KEY("playbook_id","user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mail_triage_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"thread_id" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"from_name" text DEFAULT '' NOT NULL,
	"snippet" text DEFAULT '' NOT NULL,
	"suggested_project_id" uuid,
	"suggested_matter_id" uuid,
	"confidence" text DEFAULT 'low' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'suggested' NOT NULL,
	"filing_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_group_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"thread_id" uuid,
	"message_id" uuid,
	"category" text DEFAULT 'other' NOT NULL,
	"content" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"memory_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "message_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"memory_id" uuid,
	"category" text DEFAULT 'other' NOT NULL,
	"content" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "feature_settings" (
	"workspace_id" uuid NOT NULL,
	"key" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"scope" text DEFAULT 'workspace' NOT NULL,
	"group_ids" uuid[] DEFAULT '{}' NOT NULL,
	"updated_by" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feature_settings_workspace_id_key_pk" PRIMARY KEY("workspace_id","key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notice_dismissals" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"notice_version" integer NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notice_dismissals_workspace_id_user_id_notice_version_pk" PRIMARY KEY("workspace_id","user_id","notice_version")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "space_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by" uuid,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"definition" jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_experience" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"display_name" text DEFAULT '' NOT NULL,
	"accent_color" text DEFAULT '' NOT NULL,
	"login_message" text DEFAULT '' NOT NULL,
	"logo" "bytea",
	"logo_type" text,
	"logo_version" integer DEFAULT 0 NOT NULL,
	"notice_text" text DEFAULT '' NOT NULL,
	"notice_level" text DEFAULT 'info' NOT NULL,
	"notice_active" boolean DEFAULT false NOT NULL,
	"notice_version" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN IF NOT EXISTS "fallbacks" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN IF NOT EXISTS "unacceptable" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN IF NOT EXISTS "absence_acceptable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assist_settings_workspace_id_workspaces_id_fk') THEN ALTER TABLE "assist_settings" ADD CONSTRAINT "assist_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'source_filters_workspace_id_workspaces_id_fk') THEN ALTER TABLE "source_filters" ADD CONSTRAINT "source_filters_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'source_filters_user_id_users_id_fk') THEN ALTER TABLE "source_filters" ADD CONSTRAINT "source_filters_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'thread_drafts_workspace_id_workspaces_id_fk') THEN ALTER TABLE "thread_drafts" ADD CONSTRAINT "thread_drafts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'thread_drafts_thread_id_threads_id_fk') THEN ALTER TABLE "thread_drafts" ADD CONSTRAINT "thread_drafts_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'thread_drafts_owner_id_users_id_fk') THEN ALTER TABLE "thread_drafts" ADD CONSTRAINT "thread_drafts_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'translations_workspace_id_workspaces_id_fk') THEN ALTER TABLE "translations" ADD CONSTRAINT "translations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'translations_user_id_users_id_fk') THEN ALTER TABLE "translations" ADD CONSTRAINT "translations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'translations_source_file_id_files_id_fk') THEN ALTER TABLE "translations" ADD CONSTRAINT "translations_source_file_id_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'translations_output_file_id_files_id_fk') THEN ALTER TABLE "translations" ADD CONSTRAINT "translations_output_file_id_files_id_fk" FOREIGN KEY ("output_file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'translations_saved_file_id_files_id_fk') THEN ALTER TABLE "translations" ADD CONSTRAINT "translations_saved_file_id_files_id_fk" FOREIGN KEY ("saved_file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'writing_styles_workspace_id_workspaces_id_fk') THEN ALTER TABLE "writing_styles" ADD CONSTRAINT "writing_styles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'writing_styles_owner_id_users_id_fk') THEN ALTER TABLE "writing_styles" ADD CONSTRAINT "writing_styles_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_action_plans_workspace_id_workspaces_id_fk') THEN ALTER TABLE "grid_action_plans" ADD CONSTRAINT "grid_action_plans_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_action_plans_grid_id_grids_id_fk') THEN ALTER TABLE "grid_action_plans" ADD CONSTRAINT "grid_action_plans_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_action_plans_user_id_users_id_fk') THEN ALTER TABLE "grid_action_plans" ADD CONSTRAINT "grid_action_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_cell_comments_grid_id_grids_id_fk') THEN ALTER TABLE "grid_cell_comments" ADD CONSTRAINT "grid_cell_comments_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_cell_comments_cell_id_grid_cells_id_fk') THEN ALTER TABLE "grid_cell_comments" ADD CONSTRAINT "grid_cell_comments_cell_id_grid_cells_id_fk" FOREIGN KEY ("cell_id") REFERENCES "public"."grid_cells"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_cell_comments_author_id_users_id_fk') THEN ALTER TABLE "grid_cell_comments" ADD CONSTRAINT "grid_cell_comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_cell_marks_cell_id_grid_cells_id_fk') THEN ALTER TABLE "grid_cell_marks" ADD CONSTRAINT "grid_cell_marks_cell_id_grid_cells_id_fk" FOREIGN KEY ("cell_id") REFERENCES "public"."grid_cells"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_cell_marks_grid_id_grids_id_fk') THEN ALTER TABLE "grid_cell_marks" ADD CONSTRAINT "grid_cell_marks_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_cell_marks_verified_by_users_id_fk') THEN ALTER TABLE "grid_cell_marks" ADD CONSTRAINT "grid_cell_marks_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_cell_marks_locked_by_users_id_fk') THEN ALTER TABLE "grid_cell_marks" ADD CONSTRAINT "grid_cell_marks_locked_by_users_id_fk" FOREIGN KEY ("locked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_column_configs_column_id_grid_columns_id_fk') THEN ALTER TABLE "grid_column_configs" ADD CONSTRAINT "grid_column_configs_column_id_grid_columns_id_fk" FOREIGN KEY ("column_id") REFERENCES "public"."grid_columns"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_column_configs_grid_id_grids_id_fk') THEN ALTER TABLE "grid_column_configs" ADD CONSTRAINT "grid_column_configs_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_exports_workspace_id_workspaces_id_fk') THEN ALTER TABLE "grid_exports" ADD CONSTRAINT "grid_exports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_exports_grid_id_grids_id_fk') THEN ALTER TABLE "grid_exports" ADD CONSTRAINT "grid_exports_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_exports_user_id_users_id_fk') THEN ALTER TABLE "grid_exports" ADD CONSTRAINT "grid_exports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_row_files_grid_id_grids_id_fk') THEN ALTER TABLE "grid_row_files" ADD CONSTRAINT "grid_row_files_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_row_files_row_id_grid_rows_id_fk') THEN ALTER TABLE "grid_row_files" ADD CONSTRAINT "grid_row_files_row_id_grid_rows_id_fk" FOREIGN KEY ("row_id") REFERENCES "public"."grid_rows"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_row_files_file_id_files_id_fk') THEN ALTER TABLE "grid_row_files" ADD CONSTRAINT "grid_row_files_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_row_meta_row_id_grid_rows_id_fk') THEN ALTER TABLE "grid_row_meta" ADD CONSTRAINT "grid_row_meta_row_id_grid_rows_id_fk" FOREIGN KEY ("row_id") REFERENCES "public"."grid_rows"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_row_meta_grid_id_grids_id_fk') THEN ALTER TABLE "grid_row_meta" ADD CONSTRAINT "grid_row_meta_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_row_meta_assignee_id_users_id_fk') THEN ALTER TABLE "grid_row_meta" ADD CONSTRAINT "grid_row_meta_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_settings_grid_id_grids_id_fk') THEN ALTER TABLE "grid_settings" ADD CONSTRAINT "grid_settings_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_stars_grid_id_grids_id_fk') THEN ALTER TABLE "grid_stars" ADD CONSTRAINT "grid_stars_grid_id_grids_id_fk" FOREIGN KEY ("grid_id") REFERENCES "public"."grids"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'grid_stars_user_id_users_id_fk') THEN ALTER TABLE "grid_stars" ADD CONSTRAINT "grid_stars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_exports_workspace_id_workspaces_id_fk') THEN ALTER TABLE "admin_exports" ADD CONSTRAINT "admin_exports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_exports_requested_by_users_id_fk') THEN ALTER TABLE "admin_exports" ADD CONSTRAINT "admin_exports_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'client_matter_acks_workspace_id_workspaces_id_fk') THEN ALTER TABLE "client_matter_acks" ADD CONSTRAINT "client_matter_acks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'client_matter_acks_user_id_users_id_fk') THEN ALTER TABLE "client_matter_acks" ADD CONSTRAINT "client_matter_acks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'client_matter_acks_client_matter_id_client_matters_id_fk') THEN ALTER TABLE "client_matter_acks" ADD CONSTRAINT "client_matter_acks_client_matter_id_client_matters_id_fk" FOREIGN KEY ("client_matter_id") REFERENCES "public"."client_matters"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'client_matter_tags_workspace_id_workspaces_id_fk') THEN ALTER TABLE "client_matter_tags" ADD CONSTRAINT "client_matter_tags_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'client_matter_tags_client_matter_id_client_matters_id_fk') THEN ALTER TABLE "client_matter_tags" ADD CONSTRAINT "client_matter_tags_client_matter_id_client_matters_id_fk" FOREIGN KEY ("client_matter_id") REFERENCES "public"."client_matters"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'client_matter_tags_tagged_by_users_id_fk') THEN ALTER TABLE "client_matter_tags" ADD CONSTRAINT "client_matter_tags_tagged_by_users_id_fk" FOREIGN KEY ("tagged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'client_matters_workspace_id_workspaces_id_fk') THEN ALTER TABLE "client_matters" ADD CONSTRAINT "client_matters_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'governance_settings_workspace_id_workspaces_id_fk') THEN ALTER TABLE "governance_settings" ADD CONSTRAINT "governance_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_controls_project_id_projects_id_fk') THEN ALTER TABLE "project_controls" ADD CONSTRAINT "project_controls_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_controls_workspace_id_workspaces_id_fk') THEN ALTER TABLE "project_controls" ADD CONSTRAINT "project_controls_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_builder_sessions_workspace_id_workspaces_id_fk') THEN ALTER TABLE "playbook_builder_sessions" ADD CONSTRAINT "playbook_builder_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_builder_sessions_user_id_users_id_fk') THEN ALTER TABLE "playbook_builder_sessions" ADD CONSTRAINT "playbook_builder_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_builder_sessions_playbook_id_playbooks_id_fk') THEN ALTER TABLE "playbook_builder_sessions" ADD CONSTRAINT "playbook_builder_sessions_playbook_id_playbooks_id_fk" FOREIGN KEY ("playbook_id") REFERENCES "public"."playbooks"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_members_playbook_id_playbooks_id_fk') THEN ALTER TABLE "playbook_members" ADD CONSTRAINT "playbook_members_playbook_id_playbooks_id_fk" FOREIGN KEY ("playbook_id") REFERENCES "public"."playbooks"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_members_user_id_users_id_fk') THEN ALTER TABLE "playbook_members" ADD CONSTRAINT "playbook_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'playbook_members_added_by_users_id_fk') THEN ALTER TABLE "playbook_members" ADD CONSTRAINT "playbook_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mail_triage_items_workspace_id_workspaces_id_fk') THEN ALTER TABLE "mail_triage_items" ADD CONSTRAINT "mail_triage_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mail_triage_items_user_id_users_id_fk') THEN ALTER TABLE "mail_triage_items" ADD CONSTRAINT "mail_triage_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_group_policies_workspace_id_workspaces_id_fk') THEN ALTER TABLE "memory_group_policies" ADD CONSTRAINT "memory_group_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_group_policies_group_id_groups_id_fk') THEN ALTER TABLE "memory_group_policies" ADD CONSTRAINT "memory_group_policies_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_group_policies_updated_by_users_id_fk') THEN ALTER TABLE "memory_group_policies" ADD CONSTRAINT "memory_group_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_suggestions_workspace_id_workspaces_id_fk') THEN ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_suggestions_user_id_users_id_fk') THEN ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_suggestions_thread_id_threads_id_fk') THEN ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_suggestions_message_id_messages_id_fk') THEN ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_suggestions_memory_id_memories_id_fk') THEN ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_memories_workspace_id_workspaces_id_fk') THEN ALTER TABLE "message_memories" ADD CONSTRAINT "message_memories_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_memories_message_id_messages_id_fk') THEN ALTER TABLE "message_memories" ADD CONSTRAINT "message_memories_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_memories_memory_id_memories_id_fk') THEN ALTER TABLE "message_memories" ADD CONSTRAINT "message_memories_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'feature_settings_workspace_id_workspaces_id_fk') THEN ALTER TABLE "feature_settings" ADD CONSTRAINT "feature_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'feature_settings_updated_by_users_id_fk') THEN ALTER TABLE "feature_settings" ADD CONSTRAINT "feature_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notice_dismissals_workspace_id_workspaces_id_fk') THEN ALTER TABLE "notice_dismissals" ADD CONSTRAINT "notice_dismissals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notice_dismissals_user_id_users_id_fk') THEN ALTER TABLE "notice_dismissals" ADD CONSTRAINT "notice_dismissals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'space_templates_workspace_id_workspaces_id_fk') THEN ALTER TABLE "space_templates" ADD CONSTRAINT "space_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'space_templates_created_by_users_id_fk') THEN ALTER TABLE "space_templates" ADD CONSTRAINT "space_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; END IF; END $$;--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspace_experience_workspace_id_workspaces_id_fk') THEN ALTER TABLE "workspace_experience" ADD CONSTRAINT "workspace_experience_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; END IF; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_filters_user_idx" ON "source_filters" USING btree ("user_id","source_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "thread_drafts_thread_idx" ON "thread_drafts" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "translations_user_idx" ON "translations" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "writing_styles_ws_idx" ON "writing_styles" USING btree ("workspace_id","scope");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "writing_styles_owner_idx" ON "writing_styles" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_action_plans_grid_idx" ON "grid_action_plans" USING btree ("grid_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_cell_comments_cell_idx" ON "grid_cell_comments" USING btree ("cell_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_cell_comments_grid_idx" ON "grid_cell_comments" USING btree ("grid_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_cell_marks_grid_idx" ON "grid_cell_marks" USING btree ("grid_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_column_configs_grid_idx" ON "grid_column_configs" USING btree ("grid_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_exports_grid_idx" ON "grid_exports" USING btree ("grid_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "grid_row_files_uq" ON "grid_row_files" USING btree ("grid_id","file_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_row_files_row_idx" ON "grid_row_files" USING btree ("row_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_row_meta_grid_idx" ON "grid_row_meta" USING btree ("grid_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grid_stars_user_idx" ON "grid_stars" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "admin_exports_ws_idx" ON "admin_exports" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_matter_acks_uq" ON "client_matter_acks" USING btree ("user_id","client_matter_id","policy_version");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_matter_tags_uq" ON "client_matter_tags" USING btree ("resource_type","resource_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_matter_tags_cm_idx" ON "client_matter_tags" USING btree ("client_matter_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_matters_uq" ON "client_matters" USING btree ("workspace_id","client_number","matter_number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_matters_ws_idx" ON "client_matters" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "playbook_builder_sessions_user_idx" ON "playbook_builder_sessions" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "playbook_members_user_idx" ON "playbook_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mail_triage_user_idx" ON "mail_triage_items" USING btree ("user_id","run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mail_triage_run_idx" ON "mail_triage_items" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "memory_group_policies_uq" ON "memory_group_policies" USING btree ("workspace_id","group_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "memory_suggestions_user_idx" ON "memory_suggestions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "memory_suggestions_msg_idx" ON "memory_suggestions" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "message_memories_uq" ON "message_memories" USING btree ("message_id","memory_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_memories_msg_idx" ON "message_memories" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "space_templates_ws_idx" ON "space_templates" USING btree ("workspace_id");--> statement-breakpoint
-- Phase 7 D: existing rules' fallbacks and red flags become structured entries (no-op when already filled).
update playbook_rules set fallbacks = coalesce((
  select jsonb_agg(jsonb_build_object('position', x.v, 'note', '') order by x.n)
  from jsonb_array_elements_text(fallback_positions) with ordinality as x(v, n)
), '[]'::jsonb)
where fallbacks = '[]'::jsonb and jsonb_array_length(fallback_positions) > 0;--> statement-breakpoint
update playbook_rules set unacceptable = coalesce((
  select jsonb_agg(jsonb_build_object('deviation', x.v, 'reason', '') order by x.n)
  from jsonb_array_elements_text(red_flags) with ordinality as x(v, n)
), '[]'::jsonb)
where unacceptable = '[]'::jsonb and jsonb_array_length(red_flags) > 0;
