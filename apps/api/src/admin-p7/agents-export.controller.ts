import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  agentRuns, and, customAgentShares, customAgents, desc, eq, files, getDb, inArray, isNull, sql, users,
} from '@edura/db';
import { AGENTS_EXPORT_COLUMNS } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { contentDisposition, iso } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';

export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formulas and quote everything.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

const LEVEL_RANK: Record<string, number> = { run: 1, view: 2, edit: 3, full: 4 };

/** G8: CSV of every custom agent: owner, sharing, last run and embedded files. */
@Controller('admin/agents')
@Roles('owner', 'admin')
export class AgentsExportController {
  constructor(private readonly audit: AuditService) {}

  @Get('export.csv')
  async exportCsv(@Auth() auth: AuthContext, @Res() res: Response): Promise<void> {
    const db = getDb();
    const agents = await db.select().from(customAgents).where(eq(customAgents.workspaceId, auth.workspace.id))
      .orderBy(desc(customAgents.updatedAt)).limit(5000);
    const ids = agents.map((a) => a.id);
    const owners = agents.length
      ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, [...new Set(agents.map((a) => a.ownerId))]))
      : [];
    const ownerOf = new Map(owners.map((o) => [o.id, o]));
    const shareRows = ids.length ? await db.select().from(customAgentShares).where(inArray(customAgentShares.agentId, ids)) : [];
    const shares = new Map<string, { n: number; top: string }>();
    for (const s of shareRows) {
      const cur = shares.get(s.agentId) ?? { n: 0, top: '' };
      cur.n++;
      if ((LEVEL_RANK[s.level] ?? 0) > (LEVEL_RANK[cur.top] ?? 0)) cur.top = s.level;
      shares.set(s.agentId, cur);
    }
    const runKey = sql<string>`${agentRuns.context}->>'customAgentId'`;
    const runRows = ids.length
      ? await db.select({ agentId: runKey, runs: sql<number>`count(*)::int`, last: sql<Date | string | null>`max(${agentRuns.createdAt})` })
        .from(agentRuns).where(and(eq(agentRuns.workspaceId, auth.workspace.id), inArray(runKey, ids))).groupBy(runKey)
      : [];
    const runs = new Map(runRows.map((r) => [r.agentId, r]));

    // Embedded files = explicit file ids plus the live files of the Vault projects the agent reads from.
    const knowledge = (a: typeof agents[number]) => {
      const k = (a.knowledge ?? {}) as { fileIds?: unknown; projectIds?: unknown };
      const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
      return { fileIds: list(k.fileIds), projectIds: list(k.projectIds) };
    };
    const projectIds = [...new Set(agents.flatMap((a) => knowledge(a).projectIds))];
    const filesByProject = new Map<string, string[]>();
    if (projectIds.length) {
      const rows = await db.select({ id: files.id, projectId: files.projectId }).from(files)
        .where(and(eq(files.workspaceId, auth.workspace.id), inArray(files.projectId, projectIds), isNull(files.deletedAt)));
      for (const r of rows) if (r.projectId) filesByProject.set(r.projectId, [...(filesByProject.get(r.projectId) ?? []), r.id]);
    }

    const lines = [AGENTS_EXPORT_COLUMNS.map(csvCell).join(',')];
    for (const a of agents) {
      const k = knowledge(a);
      const embedded = new Set<string>(k.fileIds);
      for (const p of k.projectIds) for (const f of filesByProject.get(p) ?? []) embedded.add(f);
      const sh = shares.get(a.id);
      const run = runs.get(a.id);
      const owner = ownerOf.get(a.ownerId);
      const sharing = a.visibility === 'published' ? 'published to workspace' : sh ? `shared (${sh.top})` : a.visibility === 'shared' ? 'shared' : 'private';
      lines.push([
        a.name, a.handle, owner?.name ?? '', owner?.email ?? '', sharing, sh?.n ?? 0, a.publishStatus, a.version, a.archived ? 'yes' : 'no',
        run?.runs ?? 0, run?.last ? iso(run.last) : '', embedded.size, iso(a.updatedAt),
      ].map(csvCell).join(','));
    }
    await this.audit.log(auth, 'agent.export', { type: 'workspace', id: auth.workspace.id }, { agents: agents.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(`agents-${new Date().toISOString().slice(0, 10)}.csv`));
    res.end(`﻿${lines.join('\r\n')}\r\n`);
  }
}
