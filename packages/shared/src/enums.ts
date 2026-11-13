/**
 * `guest` = external collaborator (Phase 2 Spaces): sees only what is shared into their spaces.
 * `requester` = Phase 13 — L1 business colleague (sales, HR, procurement) on a free Ask Legal seat: Ask Legal and their
 * own requests only, never Vault, Assist or any other workspace data (deny-by-default RequesterGuard in the API).
 */
export const WORKSPACE_ROLES = ['owner', 'admin', 'member', 'viewer', 'guest', 'requester'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const SHARE_PERMISSIONS = ['view', 'edit'] as const;
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];

export const FILE_STATUSES = ['uploaded', 'parsing', 'embedding', 'ready', 'failed'] as const;
export type FileStatus = (typeof FILE_STATUSES)[number];

/** Model tiers. Concrete model ids come from env (MODEL_DEEP / MODEL_STANDARD / MODEL_FAST). */
export const MODEL_TIERS = ['deep', 'standard', 'fast'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export const GRID_COLUMN_TYPES = ['text', 'yes_no', 'date', 'number', 'currency', 'classification', 'list', /* Phase 7 — B */ 'duration', 'verbatim', 'manual'] as const;
export type GridColumnType = (typeof GRID_COLUMN_TYPES)[number];

export const CELL_STATUSES = ['pending', 'running', 'done', 'error', 'edited'] as const;
export type CellStatus = (typeof CELL_STATUSES)[number];

/** Verdict colouring for review-grid chips. */
export const VERDICTS = ['positive', 'caution', 'negative', 'neutral'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const AGENT_RUN_STATUSES = [
  'planning', 'awaiting_approval', 'running', 'awaiting_input', 'completed', 'failed', 'cancelled',
] as const;
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

/** Public knowledge sources implemented in @edura/sources. */
export const KNOWLEDGE_SOURCE_IDS = ['edgar', 'eurlex', 'courtlistener', 'ecfr', 'uk_legislation', 'web'] as const;
export type KnowledgeSourceId = (typeof KNOWLEDGE_SOURCE_IDS)[number];

export const MAX_KNOWLEDGE_SOURCES_PER_QUERY = 5;
export const MAX_PROJECTS_PER_QUERY = 2;
export const MAX_FILE_BYTES = 500 * 1024 * 1024;
export const MAX_FILES_PER_PROJECT = 100_000;

export const SUPPORTED_EXTENSIONS = [
  'pdf', 'docx', 'rtf', 'txt', 'md', 'html', 'json', 'xml',
  'eml', 'msg', 'xlsx', 'xls', 'csv', 'pptx', 'png', 'jpg', 'jpeg', 'tiff',
  // Phase 8 — I: legacy Word and PowerPoint, GIF images, Outlook data files
  'doc', 'ppt', 'gif', 'pst',
] as const;

/** Output shape the assistant chose for a thread turn. */
export const OUTPUT_KINDS = ['answer', 'plan', 'draft'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];

export const AUDIT_ACTIONS = [
  'auth.login', 'auth.logout', 'auth.signup', 'auth.profile_update',
  'thread.create', 'thread.message', 'thread.share', 'thread.export', 'thread.delete',
  'project.create', 'project.update', 'project.delete', 'project.share',
  'file.upload', 'file.download', 'file.delete',
  'grid.create', 'grid.run', 'grid.cell_edit', 'grid.export',
  'workflow.create', 'workflow.update', 'workflow.publish', 'workflow.run',
  'agent.plan', 'agent.approve', 'agent.step', 'agent.complete',
  'library.create', 'library.delete', 'memory.update',
  'admin.member_invite', 'admin.member_role', 'admin.member_remove', 'admin.settings',
  'source.query',
  // Phase 2
  'space.create', 'space.update', 'space.delete', 'space.member_add', 'space.member_remove', 'space.resource_request', 'space.resource_approve', 'space.resource_revoke',
  'group.create', 'group.update', 'group.delete', 'wall.create', 'wall.update', 'wall.delete',
  'matter.create', 'matter.update', 'matter.delete', 'task.create', 'task.update', 'task.assign', 'task.review', 'task.delete', 'comment.create',
  'playbook.create', 'playbook.update', 'playbook.delete', 'contract.create', 'contract.review', 'contract.finding_update', 'contract.version', 'contract.export', 'contract.delete',
  'watch.feed_update', 'watch.profile_update', 'watch.item_action',
  'connector.create', 'connector.update', 'connector.delete', 'connector.tool_call',
  'schedule.create', 'schedule.update', 'schedule.delete', 'schedule.run',
  'sso.configure', 'sso.login', 'scim.token', 'scim.provision',
  // Phase 3
  'chronology.create', 'chronology.update', 'chronology.delete', 'chronology.extract', 'chronology.fact_update',
  'chronology.export', 'chronology.draft',
  'intake.type_create', 'intake.type_update', 'intake.type_delete', 'intake.rule_update', 'intake.portal_update',
  'intake.submit', 'intake.assign', 'intake.status', 'intake.message', 'intake.route', 'intake.resolve', 'intake.delete',
  'addin.pair', 'addin.revoke', 'scan.create',
  // Phase 4
  'research.create', 'research.approve', 'research.cancel', 'research.export', 'research.delete', 'citecheck.run',
  'agent_builder.create', 'agent_builder.update', 'agent_builder.delete', 'agent_builder.share', 'agent_builder.publish',
  'agent_builder.approve', 'agent_builder.run',
  'precedent.extract', 'precedent.recommend', 'precedent.decide',
  'channel.configure', 'channel.inbound', 'channel.outbound',
  'dms.connect', 'dms.disconnect', 'dms.sync_create', 'dms.sync_update', 'dms.sync_delete', 'dms.sync_run',
  // Phase 5
  'graph.ingest', 'graph.edge_update',
  'eval.set_create', 'eval.set_update', 'eval.run', 'eval.cancel',
  'dms.watch', 'teams.configure', 'teams.message', 'mail.connect', 'mail.disconnect', 'mail.file',
  'security.key_configure', 'security.key_rotate', 'security.key_revoke', 'security.region_update', 'security.dlp_update',
  'security.dlp_hit', 'security.siem_configure', 'security.siem_test', 'security.limit_update', 'security.limit_hit',
  // Phase 6
  'api_key.create', 'api_key.revoke', 'api.request',
  'webhook.create', 'webhook.update', 'webhook.delete', 'webhook.rotate_secret', 'webhook.test', 'webhook.replay',
  'document.create', 'document.update', 'document.delete', 'document.share', 'document.restore', 'document.import', 'document.export',
  'document.comment', 'document.ai',
  'workspace.locale_update', 'reembed.start',
  // Phase 7 — A (Assist)
  'writing_style.create', 'writing_style.update', 'writing_style.delete',
  'source_filter.create', 'source_filter.update', 'source_filter.delete',
  'assist.settings_update', 'assist.translate', 'assist.translation_save',
  'assist.draft_create', 'assist.draft_update', 'assist.draft_delete', 'assist.draft_save',
  // Phase 7 — B (review grids)
  'grid.settings', 'grid.cell_mark', 'grid.comment', 'grid.rows', 'grid.star', 'grid.action_plan', 'grid.action_apply', 'grid.export_ready',
  // Phase 7 — C (Vault and governance)
  'project.restore', 'project.purge', 'file.restore', 'file.purge', 'file.duplicate', 'file.log_export',
  'project.controls_update', 'project.transfer', 'project.convert', 'project.folder_upload',
  'retention.update', 'retention.sweep', 'client_matter.import', 'client_matter.update', 'client_matter.tag',
  'client_matter.ack', 'governance.update', 'export.create', 'export.download',
  // Phase 7 — D (playbook review)
  'playbook.member_update', 'playbook.builder', 'contract.review_params', 'contract.follow_up', 'contract.memo_export',
  'addin.alternatives', 'addin.agent_run',
  // Phase 7 — F (file outputs, Outlook agents, memory)
  'export.generate', 'memory.suggest', 'memory.suggestion_accept', 'memory.suggestion_dismiss', 'memory.policy_update', 'outlook.triage', 'outlook.triage_apply',
  // Phase 7 — G (admin, features, spaces)
  'feature.update', 'branding.update', 'notice.update', 'space_template.create', 'space_template.update', 'space_template.delete', 'space.from_template', 'space.org_access', 'space.preview', 'agent.export',
  // Phase 8 — S (security and governance)
  'auth.lockout', 'auth.rate_limited', 'auth.password_change', 'auth.password_reset_request', 'auth.password_reset',
  'auth.mfa_enrol', 'auth.mfa_disable', 'auth.mfa_reset', 'auth.mfa_challenge', 'auth.mfa_recovery_regenerate', 'auth.mfa_policy',
  'oidc.configure', 'oidc.login', 'connector.tool_changed', 'connector.tool_approve', 'connector.groups_update', 'connector.confirm',
  // Phase 8 — P (sharing and spaces)
  'share.grant', 'share.revoke', 'space.guest_group_link', 'space.guest_group_unlink', 'space.guest_group_sync',
  // Phase 8 — W (Word and Outlook add-ins)
  'addin.preset', 'addin.template_prefill', 'addin.edit_feedback', 'addin.outlook_agent_run', 'addin.review_draft',
  // Phase 8 — M (email, cost attribution, public API)
  'email.preferences_update', 'email.test_send', 'scim.profile_update',
  // Phase 8 — I (ingest and PDF output)
  'file.password_unlock', 'contract.convert_docx',
  // Phase 8 — G (grids, DMS and Vault agents, suggestions, library)
  'grid.search', 'grid.column_language', 'grid.group_folder', 'dms.agent_search', 'dms.agent_import', 'vault.organise_plan', 'vault.organise_apply',
  'vault.organise_discard', 'assist.domain_prefs', 'library.update', 'library.tag', 'library.template_upload', 'library.template_delete',
  // Phase 8 — F (Office editing, export formatting, workflow builder)
  'office.edit_propose', 'office.edit_apply', 'office.edit_discard', 'office.version_restore', 'export.settings_update',
  'export.template_upload', 'export.template_update', 'export.template_delete', 'workflow.proposal', 'workflow.proposal_decide',
  'agent_builder.proposal', 'agent_builder.proposal_decide', 'agent.step_skip', 'agent.step_retry',
  // Phase 8 — H (organisation context, horizon scanning, facts)
  'orgcontext.update', 'orgcontext.restore', 'playbook.interview', 'watch.gap_analysis', 'watch.catalogue_enable', 'matter.facts_sync', 'matter.fact_outdated',
  // Phase 11 — B2 (hosted MCP server)
  'mcp.client_register', 'mcp.grant', 'mcp.deny', 'mcp.revoke', 'mcp.token_reuse', 'mcp.tool_call', 'mcp.settings_update',
  // Phase 11 — S1 (security fixes)
  'auth.email_verified', 'auth.email_verification_sent', 'schedule.access_lost',
  // Phase 11 — B1 (plans and billing)
  'billing.plan_change', 'billing.plan_change_scheduled', 'billing.subscription_cancel', 'billing.subscription_resume', 'billing.overage_policy',
  'billing.seat_assign', 'billing.account_update', 'billing.addon_purchase', 'billing.addon_cancel', 'billing.invoice_issue',
  'billing.invoice_pay', 'billing.invoice_paid', 'billing.invoice_void', 'billing.credits_grant', 'billing.period_rollover',
  'billing.past_due', 'billing.trial_reminder', 'billing.trial_expired', 'billing.limit_hit',
  // Phase 11 — B3 (preview features, AI services, support, insights extras, sensitive exports)
  'preview.terms_accept', 'ai_service.accept', 'ai_service.update', 'support.create', 'support.update', 'support.comment',
  'support.attachment_download', 'insights.question_save', 'insights.question_delete', 'insights.question_run', 'insights.report_export',
  'export.policy_update', 'api_key.sensitive_exports', 'audit.query',
  // Phase 11 — B5 (agent guardrails, simulation)
  'guardrails.update', 'guardrails.block', 'simulation.test_set_save', 'simulation.test_set_delete', 'simulation.run', 'simulation.cancel',
  // Phase 13 — V (answer feedback, value realisation, adoption analytics)
  'feedback.submit', 'feedback.delete', 'feedback.eval_case', 'value.assumptions_update', 'value.report_export', 'adoption.refresh',
  // Phase 13 — A1 (guided activation, starter packs, workflow pins)
  'activation.step_complete', 'activation.complete', 'activation.dismiss', 'activation.profile_update',
  'starter_pack.load', 'starter_pack.remove', 'workflow.pin', 'workflow.unpin',
  'activation.org_type', 'invite_link.create', 'invite_link.revoke', 'invite_link.join', 'ui.preferences_update',
  // Phase 13 — L1 (Ask Legal business self-service)
  'ask_legal.config_update', 'ask_legal.ask', 'ask_legal.send', 'ask_legal.feedback', 'ask_legal.promote', 'ask_legal.nda',
  'ask_legal.contract_review', 'ask_legal.requester_invite', 'ask_legal.source_view',
  // Phase 14 — P1 ("We act for" party context)
  'contract.party_update', 'matter.party_update', 'workspace.party_update',
  // Phase 14 — P3
  'settings.case_law_token_set', 'settings.case_law_token_removed', 'grid.risk_rule_update',
  // Phase 14 — M (matter hub, one Drafts list, client-email mode)
  'matter.link', 'matter.unlink', 'client_email.create', 'client_email.deliver', 'email.profile_update',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * Phase 6 — domain events delivered to webhooks and listed at `/api/v1/events` (`emitDomainEvent` in @edura/queue).
 * Adding a type is additive; never rename or remove one (it is part of the public API).
 */
export const DOMAIN_EVENT_TYPES = [
  'file.ready', 'contract.review_completed', 'intake.request_created', 'intake.request_resolved',
  'agent.run_completed', 'research.run_completed', 'chronology.ready', 'document.updated',
] as const;
export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

/** Phase 6 — UI and answer languages. */
export const LOCALES = ['en', 'de', 'fr', 'es', 'it', 'pt'] as const;
export type Locale = (typeof LOCALES)[number];
