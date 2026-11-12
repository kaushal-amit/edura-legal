// Phase 11 — J (job reliability and list performance). No new tables or columns: grid cells are claimed atomically
// with their status and updated_at (the claim token), so only indexes are added. Drizzle cannot declare an index on a
// table defined in another file, so they are listed here for the migration (dev: packages/db/dev/phase11-j.sql).
export const PHASE11_J_INDEXES = [
  `create index if not exists grid_cells_running_idx on grid_cells (updated_at) where status = 'running'`,
  `create index if not exists grid_cells_pending_idx on grid_cells (grid_id, column_id) where status = 'pending'`,
  `create index if not exists grid_rows_grid_ordinal_idx on grid_rows (grid_id, ordinal)`,
  `create index if not exists agent_runs_active_idx on agent_runs (updated_at) where status in ('planning', 'running')`,
  `create index if not exists matters_ws_updated_idx on matters (workspace_id, updated_at desc, id desc)`,
  `create index if not exists contracts_ws_updated_idx on contracts (workspace_id, updated_at desc, id desc)`,
  `create index if not exists files_project_created_idx on files (project_id, created_at desc, id desc) where deleted_at is null`,
  `create index if not exists tasks_reviewer_idx on tasks (reviewer_id)`,
] as const;
