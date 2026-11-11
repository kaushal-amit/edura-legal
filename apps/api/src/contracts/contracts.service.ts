import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  and, asc, contractFindings, contracts, contractVersions, desc, eq, files, getDb, inArray, matters, playbookRules, playbooks, sql, users,
} from '@edura/db';
import {
  CONTRACT_FINDING_LABELS,
  type Citation, type ContractDetailDTO, type ContractFindingDTO, type ContractLabelCounts, type ContractRiskLevel,
  type ContractSummaryDTO, type ContractVersionDTO, type PlaybookDTO, type PlaybookDetailDTO, type PlaybookRuleDTO,
} from '@edura/shared';
import { AccessService, assertUuid, type Need, type Permission } from '../common/access.service.js';
import { wallBlocks } from '../common/screening.js';
import { isAdminRole, type AuthContext } from '../common/types.js';

export type ContractRow = typeof contracts.$inferSelect;
export type PlaybookRow = typeof playbooks.$inferSelect;
type FindingRow = typeof contractFindings.$inferSelect;

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();
const RANK: Record<Permission, number> = { view: 1, edit: 2, admin: 3, owner: 4 };

function satisfies(p: Permission, need: Need): boolean {
  if (p === 'owner' || p === 'admin') return true;
  return need === 'view' || (need === 'edit' && p === 'edit');
}

export function toFindingDTO(f: FindingRow): ContractFindingDTO {
  const m = (f.metadata ?? {}) as Record<string, unknown>;
  return {
    id: f.id, versionId: f.versionId, ruleId: f.ruleId, ruleTitle: f.ruleTitle,
    ordinal: typeof m.ordinal === 'number' ? m.ordinal : 0,
    severity: m.severity === 'low' || m.severity === 'high' ? m.severity : 'medium',
    label: f.label, status: f.status, clauseText: f.clauseText, clauseExact: m.clauseExact === true,
    explanation: f.explanation, suggestedRedline: f.suggestedRedline,
    originalRedline: typeof m.originalRedline === 'string' ? m.originalRedline : null,
    citations: f.citations ?? [], error: f.error, editedBy: f.editedBy, updatedAt: iso(f.updatedAt),
  };
}

export function toRuleDTO(r: typeof playbookRules.$inferSelect): PlaybookRuleDTO {
  return {
    id: r.id, ordinal: r.ordinal, title: r.title, standardPosition: r.standardPosition,
    fallbackPositions: r.fallbackPositions ?? [], redFlags: r.redFlags ?? [], guidance: r.guidance, severity: r.severity,
  };
}

/** Access rules for contracts and playbooks (wraps the shared AccessService). */
@Injectable()
export class ContractsService {
  constructor(private readonly access: AccessService) {}

  /**
   * Contract permission: an ethical wall blocks everything; otherwise the best of the contract's own
   * owner/admin/share/space permission, the linked matter's permission and the linked project's permission.
   */
  async permission(auth: AuthContext, c: ContractRow): Promise<Permission | null> {
    if (await wallBlocks(auth, 'contract', c.id)) return null;
    let best = await this.access.permissionFor(auth, 'contract', c.id, c.ownerId);
    const consider = (p: Permission | null) => {
      if (!p) return;
      const mapped: Permission = p === 'view' ? 'view' : 'edit';
      if (!best || RANK[mapped] > RANK[best]) best = mapped;
    };
    if (best === 'owner' || best === 'admin') return best;
    if (c.matterId) {
      const [m] = await getDb().select({ id: matters.id, ownerId: matters.ownerId }).from(matters)
        .where(and(eq(matters.id, c.matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
      if (m && !(await wallBlocks(auth, 'matter', m.id))) consider(await this.access.permissionFor(auth, 'matter', m.id, m.ownerId));
    }
    if (c.projectId && best !== 'edit') {
      const viaProject = await this.access.project(auth, c.projectId, 'view').catch(() => null);
      consider(viaProject?.permission ?? null);
    }
    return best;
  }

  /** Workspace-scoped load + access check: 404 when invisible, 403 when the permission is too low. */
  async contract(auth: AuthContext, id: string, need: Need = 'view'): Promise<{ contract: ContractRow; permission: Permission }> {
    assertUuid(id, 'Contract');
    const [contract] = await getDb().select().from(contracts)
      .where(and(eq(contracts.id, id), eq(contracts.workspaceId, auth.workspace.id))).limit(1);
    if (!contract) throw new NotFoundException('Contract not found');
    const permission = await this.permission(auth, contract);
    if (!permission) throw new NotFoundException('Contract not found');
    if (!satisfies(permission, need)) throw new ForbiddenException(`You do not have ${need} access to this contract`);
    return { contract, permission };
  }

  /** Contracts the caller can see, with their permission. */
  async visibleContracts(auth: AuthContext, rows: ContractRow[]): Promise<Array<{ contract: ContractRow; permission: Permission }>> {
    const out: Array<{ contract: ContractRow; permission: Permission }> = [];
    for (const c of rows) {
      const p = await this.permission(auth, c);
      if (p) out.push({ contract: c, permission: p });
    }
    return out;
  }

  // ── Playbooks: visible to their owner, admins, and everyone in the workspace once published. ──

  canSeePlaybook(auth: AuthContext, p: PlaybookRow): boolean {
    if (auth.role === 'guest') return false;
    return p.published || p.ownerId === auth.user.id || isAdminRole(auth.role);
  }

  canEditPlaybook(auth: AuthContext, p: PlaybookRow): boolean {
    return auth.role !== 'viewer' && auth.role !== 'guest' && (p.ownerId === auth.user.id || isAdminRole(auth.role));
  }

  async playbook(auth: AuthContext, id: string, need: 'view' | 'edit' = 'view'): Promise<PlaybookRow> {
    assertUuid(id, 'Playbook');
    const [p] = await getDb().select().from(playbooks)
      .where(and(eq(playbooks.id, id), eq(playbooks.workspaceId, auth.workspace.id))).limit(1);
    if (!p || !this.canSeePlaybook(auth, p)) throw new NotFoundException('Playbook not found');
    if (need === 'edit' && !this.canEditPlaybook(auth, p)) throw new ForbiddenException('Only the playbook owner or an admin can change it');
    return p;
  }

  /** A playbook id from the client, for use on a contract (must be visible). */
  async assertPlaybookUsable(auth: AuthContext, id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    return (await this.playbook(auth, id, 'view')).id;
  }

  async assertMatter(auth: AuthContext, matterId: string, need: Need): Promise<typeof matters.$inferSelect> {
    assertUuid(matterId, 'Matter');
    const [m] = await getDb().select().from(matters).where(and(eq(matters.id, matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
    if (!m) throw new BadRequestException('Matter not found');
    await this.access.resource(auth, 'matter', m.id, m.ownerId, need, 'Matter');
    return m;
  }

  async playbookDTOs(auth: AuthContext, rows: PlaybookRow[]): Promise<PlaybookDTO[]> {
    if (!rows.length) return [];
    const counts = await getDb().select({ id: playbookRules.playbookId, n: sql<number>`count(*)::int` }).from(playbookRules)
      .where(inArray(playbookRules.playbookId, rows.map((r) => r.id))).groupBy(playbookRules.playbookId);
    const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
    return rows.map((p) => this.playbookDTO(auth, p, byId.get(p.id) ?? 0));
  }

  playbookDTO(auth: AuthContext, p: PlaybookRow, ruleCount: number): PlaybookDTO {
    return {
      id: p.id, name: p.name, description: p.description, contractType: p.contractType, partySide: p.partySide,
      published: p.published, ownerId: p.ownerId, ruleCount,
      template: typeof p.metadata?.template === 'string' ? p.metadata.template : null,
      canEdit: this.canEditPlaybook(auth, p), updatedAt: iso(p.updatedAt),
    };
  }

  async playbookDetail(auth: AuthContext, p: PlaybookRow): Promise<PlaybookDetailDTO> {
    const rules = await getDb().select().from(playbookRules).where(eq(playbookRules.playbookId, p.id)).orderBy(asc(playbookRules.ordinal));
    return { ...this.playbookDTO(auth, p, rules.length), rules: rules.map(toRuleDTO) };
  }

  // ── Contract DTOs ──

  async summaries(items: Array<{ contract: ContractRow; permission: Permission }>): Promise<ContractSummaryDTO[]> {
    if (!items.length) return [];
    const db = getDb();
    const ids = items.map((i) => i.contract.id);
    const fileIds = [...new Set(items.map((i) => i.contract.fileId))];
    const pbIds = [...new Set(items.map((i) => i.contract.playbookId).filter((x): x is string => !!x))];
    const ownerIds = [...new Set(items.map((i) => i.contract.ownerId))];
    const [fileRows, pbRows, ownerRows, versionRows] = await Promise.all([
      db.select({ id: files.id, name: files.name, status: files.status }).from(files).where(inArray(files.id, fileIds)),
      pbIds.length ? db.select({ id: playbooks.id, name: playbooks.name }).from(playbooks).where(inArray(playbooks.id, pbIds)) : Promise.resolve([]),
      db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds)),
      db.select({ id: contractVersions.id, contractId: contractVersions.contractId, versionNumber: contractVersions.versionNumber })
        .from(contractVersions).where(inArray(contractVersions.contractId, ids)),
    ]);
    const latest = new Map<string, { id: string; n: number }>();
    for (const v of versionRows) {
      const cur = latest.get(v.contractId);
      if (!cur || v.versionNumber > cur.n) latest.set(v.contractId, { id: v.id, n: v.versionNumber });
    }
    const latestIds = [...latest.values()].map((v) => v.id);
    const counts = latestIds.length ? await db.select({
      versionId: contractFindings.versionId, label: contractFindings.label, status: contractFindings.status, n: sql<number>`count(*)::int`,
    }).from(contractFindings).where(inArray(contractFindings.versionId, latestIds))
      .groupBy(contractFindings.versionId, contractFindings.label, contractFindings.status) : [];
    const fileBy = new Map(fileRows.map((f) => [f.id, f]));
    const pbBy = new Map(pbRows.map((p) => [p.id, p.name]));
    const ownerBy = new Map(ownerRows.map((u) => [u.id, u.name]));
    return items.map(({ contract: c, permission }) => {
      const v = latest.get(c.id);
      const labelCounts = Object.fromEntries(CONTRACT_FINDING_LABELS.map((l) => [l, 0])) as ContractLabelCounts;
      let pendingCount = 0;
      for (const r of counts) {
        if (r.versionId !== v?.id) continue;
        if (r.status === 'pending' || r.status === 'running') pendingCount += Number(r.n);
        else if (r.label) labelCounts[r.label] += Number(r.n);
      }
      const f = fileBy.get(c.fileId);
      const risk = c.metadata?.riskLevel;
      return {
        id: c.id, title: c.title, counterparty: c.counterparty, contractType: c.contractType, status: c.status,
        playbookId: c.playbookId, playbookName: c.playbookId ? pbBy.get(c.playbookId) ?? null : null,
        projectId: c.projectId, matterId: c.matterId, fileId: c.fileId, fileName: f?.name ?? '', fileStatus: f?.status ?? 'failed',
        ownerId: c.ownerId, ownerName: ownerBy.get(c.ownerId) ?? null, versionNumber: v?.n ?? 1,
        riskLevel: risk === 'low' || risk === 'medium' || risk === 'high' ? (risk as ContractRiskLevel) : null,
        labelCounts, pendingCount, permission, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
      };
    });
  }

  async versions(contractId: string): Promise<ContractVersionDTO[]> {
    const rows = await getDb().select({ v: contractVersions, fileName: files.name, fileStatus: files.status })
      .from(contractVersions).innerJoin(files, eq(files.id, contractVersions.fileId))
      .where(eq(contractVersions.contractId, contractId)).orderBy(asc(contractVersions.versionNumber));
    return rows.map(({ v, fileName, fileStatus }) => ({
      id: v.id, versionNumber: v.versionNumber, fileId: v.fileId, fileName, fileStatus, note: v.note, createdBy: v.createdBy, createdAt: iso(v.createdAt),
    }));
  }

  async detail(c: ContractRow, permission: Permission): Promise<ContractDetailDTO> {
    const [summary] = await this.summaries([{ contract: c, permission }]);
    const versions = await this.versions(c.id);
    const current = versions[versions.length - 1] ?? null;
    const findings = current
      ? await getDb().select().from(contractFindings).where(and(eq(contractFindings.contractId, c.id), eq(contractFindings.versionId, current.id)))
      : [];
    const meta = (c.metadata ?? {}) as Record<string, unknown>;
    return {
      ...summary!,
      summary: c.summary,
      summaryCitations: Array.isArray(meta.summaryCitations) ? (meta.summaryCitations as Citation[]) : [],
      error: c.error,
      currentVersionId: current?.id ?? null,
      versions,
      findings: findings.map(toFindingDTO).sort((a, b) => a.ordinal - b.ordinal || a.ruleTitle.localeCompare(b.ruleTitle)),
      intake: {
        suggestedPlaybookId: typeof meta.suggestedPlaybookId === 'string' ? meta.suggestedPlaybookId : null,
        detectedBy: meta.detectedBy === 'model' || meta.detectedBy === 'mock' || meta.detectedBy === 'filename' ? meta.detectedBy : null,
      },
    };
  }

  async allFindings(contractId: string): Promise<ContractFindingDTO[]> {
    const rows = await getDb().select().from(contractFindings).where(eq(contractFindings.contractId, contractId)).orderBy(desc(contractFindings.updatedAt));
    return rows.map(toFindingDTO);
  }
}
