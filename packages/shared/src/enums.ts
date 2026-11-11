/** `guest` = external collaborator (Phase 2 Spaces): sees only what is shared into their spaces. */
export const WORKSPACE_ROLES = ['owner', 'admin', 'member', 'viewer', 'guest'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const SHARE_PERMISSIONS = ['view', 'edit'] as const;
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];

export const FILE_STATUSES = ['uploaded', 'parsing', 'embedding', 'ready', 'failed'] as const;
export type FileStatus = (typeof FILE_STATUSES)[number];

/** Model tiers. Concrete model ids come from env (MODEL_DEEP / MODEL_STANDARD / MODEL_FAST). */
export const MODEL_TIERS = ['deep', 'standard', 'fast'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export const GRID_COLUMN_TYPES = ['text', 'yes_no', 'date', 'number', 'currency', 'classification', 'list'] as const;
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
] as const;

/** Output shape the assistant chose for a thread turn. */
export const OUTPUT_KINDS = ['answer', 'plan', 'draft'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];

export const AUDIT_ACTIONS = [
  'auth.login', 'auth.logout', 'auth.signup',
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
  'intake.submit', 'intake.assign', 'intake.status', 'intake.message', 'intake.route', 'intake.resolve',
  'addin.pair', 'addin.revoke', 'scan.create',
  // Phase 4
  'research.create', 'research.approve', 'research.cancel', 'research.export', 'citecheck.run',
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
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
