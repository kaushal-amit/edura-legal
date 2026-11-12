import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  and, asc, contractFindings, contracts, contractVersions, desc, eq, files, getDb, inArray, internalSpaceGrants, matters, playbookMembers, playbookRules, playbooks, sql, users,
} from '@edura/db';
import { channel, enqueueContract, enqueuePrecedent, publish } from '@edura/queue';
import {
  CONTRACT_FINDING_LABELS,
  type Citation, type ContractDetailDTO, type ContractFindingDTO, type ContractLabelCounts, type ContractRiskLevel,
  type ContractSummaryDTO, type ContractVersionDTO, type PlaybookDTO, type PlaybookDetailDTO, type PlaybookRuleDTO,
} from '@edura/shared';
import { AccessService, assertUuid, type Need, type Permission } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { wallBlocks } from '../common/screening.js';
import { isAdminRole, type AuthContext } from '../common/types.js';
import { storeUploads } from '../common/uploads.js';

export type ContractRow = typeof contracts.$inferSelect;
export type PlaybookRow = typeof playbooks.$inferSelect;
type FindingRow = typeof contractFindings.$inferSelect;

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();
const RANK: Record<Permission, number> = { view: 1, edit: 2, admin: 3, owner: 4 };

function satisfies(p: Permission, need: Need): boolean {
  if (p === 'owner' || p === 'admin') return true;
  return need === 'view' || (need === 'edit' && p === 'edit');
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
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

/** Options for creating a contract from an upload (or an already stored file). */
export interface CreateFromUploadOptions {
  playbookId?: string | null;
  projectId?: string | null;
  matterId?: string | null;
  /** Overrides the detected title. */
  title?: string | null;
  /** Start the playbook review right after creation (needs a playbook). */
  autoReview?: boolean;
  /** Recorded in contracts.metadata.source and the audit trail, e.g. "word-addin". */
  source?: string;
  versionNote?: string;
}

export interface CreatedFromUpload { contractId: string; fileId: string; pending: number }

/** Access rules for contracts and playbooks (wraps the shared AccessService). */
@Injectable()
export class ContractsService {
  private readonly logger = new Logger('Contracts');

  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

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
  // Phase 7 — D: plus explicit editor / viewer roles (playbook_members). An editor can change the playbook;
  // a viewer can see it while it is still a draft.

  /** The caller's editor / viewer roles on these playbooks. */
  async memberRoles(auth: AuthContext, ids: string[]): Promise<Map<string, 'editor' | 'viewer'>> {
    if (!ids.length) return new Map();
    const rows = await getDb().select({ id: playbookMembers.playbookId, role: playbookMembers.role }).from(playbookMembers)
      .where(and(eq(playbookMembers.userId, auth.user.id), inArray(playbookMembers.playbookId, ids)));
    const out = new Map(rows.map((r) => [r.id, r.role]));
    // Phase 8 — P: group / workspace-wide grants (shares rows of type 'playbook') and approved space shares to
    // internal space members. Guests never reach playbooks. The strongest role wins.
    if (auth.role === 'guest') return out;
    const [granted, viaSpace] = await Promise.all([
      this.access.sharedPermissions(auth, 'playbook', ids),
      internalSpaceGrants(auth.workspace.id, auth.user.id, 'playbook', ids),
    ]);
    for (const src of [granted, viaSpace]) {
      for (const [id, p] of src) if (out.get(id) !== 'editor') out.set(id, p === 'edit' ? 'editor' : 'viewer');
    }
    return out;
  }

  canSeePlaybook(auth: AuthContext, p: PlaybookRow, role?: 'editor' | 'viewer' | null): boolean {
    if (auth.role === 'guest') return false;
    return p.published || p.ownerId === auth.user.id || isAdminRole(auth.role) || !!role;
  }

  canEditPlaybook(auth: AuthContext, p: PlaybookRow, role?: 'editor' | 'viewer' | null): boolean {
    return auth.role !== 'viewer' && auth.role !== 'guest' && (p.ownerId === auth.user.id || isAdminRole(auth.role) || role === 'editor');
  }

  async playbook(auth: AuthContext, id: string, need: 'view' | 'edit' = 'view'): Promise<PlaybookRow> {
    assertUuid(id, 'Playbook');
    const [p] = await getDb().select().from(playbooks)
      .where(and(eq(playbooks.id, id), eq(playbooks.workspaceId, auth.workspace.id))).limit(1);
    const role = p ? (await this.memberRoles(auth, [p.id])).get(p.id) ?? null : null;
    if (!p || !this.canSeePlaybook(auth, p, role)) throw new NotFoundException('Playbook not found');
    if (need === 'edit' && !this.canEditPlaybook(auth, p, role)) throw new ForbiddenException('Only the playbook owner, an editor or an admin can change it');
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
    const roles = await this.memberRoles(auth, rows.map((r) => r.id));
    return rows.map((p) => this.playbookDTO(auth, p, byId.get(p.id) ?? 0, roles.get(p.id) ?? null));
  }

  playbookDTO(auth: AuthContext, p: PlaybookRow, ruleCount: number, role?: 'editor' | 'viewer' | null): PlaybookDTO {
    return {
      id: p.id, name: p.name, description: p.description, contractType: p.contractType, partySide: p.partySide,
      published: p.published, ownerId: p.ownerId, ruleCount,
      template: typeof p.metadata?.template === 'string' ? p.metadata.template : null,
      canEdit: this.canEditPlaybook(auth, p, role), updatedAt: iso(p.updatedAt),
    };
  }

  async playbookDetail(auth: AuthContext, p: PlaybookRow): Promise<PlaybookDetailDTO> {
    const rules = await getDb().select().from(playbookRules).where(eq(playbookRules.playbookId, p.id)).orderBy(asc(playbookRules.ordinal));
    const role = (await this.memberRoles(auth, [p.id])).get(p.id) ?? null;
    return { ...this.playbookDTO(auth, p, rules.length, role), rules: rules.map(toRuleDTO) };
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

  // ── Creation from an upload (shared by POST /contracts, the Word add-in and any caller with a stored file) ──

  /** Project and matter for a new contract (the matter's project is used when no project is given). */
  async targets(auth: AuthContext, projectId?: string | null, matterId?: string | null): Promise<{ projectId: string | null; matterId: string | null }> {
    let project = projectId ?? null;
    if (project) await this.access.project(auth, project, 'edit');
    let matter: string | null = null;
    if (matterId) {
      const m = await this.assertMatter(auth, matterId, 'edit');
      matter = m.id;
      if (!project && m.projectId) {
        const ok = await this.access.project(auth, m.projectId, 'edit').then(() => true).catch(() => false);
        if (ok) project = m.projectId;
      }
    }
    return { projectId: project, matterId: matter };
  }

  /** Title, counterparty, type and playbook suggestion from the file bytes (fast tier). Never throws. */
  async detect(auth: AuthContext, buffer: Buffer, fileName: string, ext: string) {
    const fallback = {
      title: fileName.replace(/\.[a-z0-9]+$/i, ''), counterparty: '', contractType: '', playbookId: null as string | null,
      detectedBy: 'filename' as 'filename' | 'model' | 'mock',
    };
    try {
      const parsed = await withTimeout(retrieval().parseDocument(buffer, ext), 20_000);
      if (!parsed.text.trim()) return fallback;
      const rows = await getDb().select().from(playbooks).where(eq(playbooks.workspaceId, auth.workspace.id));
      const visible = rows.filter((p) => this.canSeePlaybook(auth, p));
      return await withTimeout(ai().detectContractIntake({
        workspaceId: auth.workspace.id, userId: auth.user.id, allowed: auth.workspace.settings?.allowedModelTiers,
        fileName, text: parsed.text,
        playbooks: visible.map((p) => ({ id: p.id, name: p.name, contractType: p.contractType, description: p.description })),
      }), 30_000);
    } catch (e) {
      this.logger.warn(`intake detection failed: ${(e as Error).message}`);
      return fallback;
    }
  }

  /**
   * Creates a contract and its version 1 from a multipart upload (`Express.Multer.File`) or from a stored file
   * (`{fileId}`; the caller must be able to read it). Detects title, counterparty, type and playbook, audits
   * `contract.create`, and starts the review when `autoReview` is set and a playbook is chosen.
   */
  async createFromUpload(auth: AuthContext, upload: Express.Multer.File | { fileId: string }, opts: CreateFromUploadOptions = {}): Promise<CreatedFromUpload> {
    const t = await this.targets(auth, opts.projectId, opts.matterId);
    const explicitPlaybook = await this.assertPlaybookUsable(auth, opts.playbookId);
    let file: typeof files.$inferSelect;
    let buffer: Buffer;
    if ('fileId' in upload) {
      const { file: stored } = await this.access.file(auth, upload.fileId, 'view');
      file = stored;
      buffer = (await retrieval().readFileContent(stored.id)).buffer;
    } else {
      [file] = await storeUploads(auth, [upload], { projectId: t.projectId });
      buffer = upload.buffer;
    }
    const detected = await this.detect(auth, buffer, file!.name, file!.ext);
    const playbookId = explicitPlaybook ?? detected.playbookId;
    const c = await ai().createContractFromFile({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, fileId: file!.id, projectId: t.projectId, matterId: t.matterId,
      playbookId, title: (opts.title ?? detected.title).slice(0, 300) || file!.name,
      counterparty: detected.counterparty, contractType: detected.contractType,
      metadata: { suggestedPlaybookId: detected.playbookId, detectedBy: detected.detectedBy, ...(opts.source ? { source: opts.source } : {}) },
      versionNote: opts.versionNote ?? 'Initial upload', createdBy: auth.user.id,
    });
    await this.audit.log(auth, 'contract.create', { type: 'contract', id: c.id }, {
      fileId: file!.id, name: file!.name, playbookId, projectId: t.projectId, matterId: t.matterId,
      ...(opts.source ? { source: opts.source } : {}),
    });
    let pending = 0;
    if (opts.autoReview && playbookId) pending = (await this.startReview(auth, c.id, {})).pending;
    return { contractId: c.id, fileId: file!.id, pending };
  }

  /** Creates the pending findings, queues the review and tells the live stream. */
  async startReview(auth: AuthContext, contractId: string, opts: { findingIds?: string[]; playbookId?: string }): Promise<{ pending: number }> {
    let pending: number;
    try {
      pending = (await ai().prepareContractReview(contractId, opts)).pending;
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    await enqueueContract({ contractId, action: 'review', ...(opts.findingIds?.length ? { findingIds: opts.findingIds } : {}) });
    await publish(channel.contract(contractId), { type: 'contract.status', contractId, status: 'reviewing' }).catch(() => undefined);
    await this.audit.log(auth, 'contract.review', { type: 'contract', id: contractId }, { findings: pending, partial: !!opts.findingIds?.length });
    return { pending };
  }

  /**
   * A contract is executed: records the execution date and queues the extraction of its positions into the
   * precedent bank. The worker then refreshes the playbook recommendations for the workspace.
   */
  async recordExecution(auth: AuthContext, c: ContractRow, executedAt: Date): Promise<void> {
    await getDb().update(contracts).set({
      metadata: { ...(c.metadata ?? {}), executedAt: executedAt.toISOString() }, updatedAt: new Date(),
    }).where(eq(contracts.id, c.id));
    await enqueuePrecedent({ action: 'extract', contractId: c.id }).catch((e: Error) => this.logger.warn(`precedent extract not queued: ${e.message}`));
    await this.audit.log(auth, 'precedent.extract', { type: 'contract', id: c.id }, { executedAt: executedAt.toISOString() });
  }
}
