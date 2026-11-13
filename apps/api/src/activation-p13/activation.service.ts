// Phase 13 — A1: setup checklist. Steps complete themselves from evidence that already exists (audit events and rows);
// nobody ticks anything. Each step is recorded once with the time of its first evidence, with an
// `activation.step_complete` audit event; the checklist emits `activation.complete` when every required step is done.
import { Injectable, Logger } from '@nestjs/common';
import {
  activationChecklists, activationStepCompletions, and, eq, getDb, memberships, sampleResources, sql, starterPackLoads,
} from '@edura/db';
import {
  STARTER_PACKS, activationStepsFor, profileForOrgType, type ActivationOrgType, type ActivationProfile, type ActivationScope, type ActivationStateDTO, type ActivationStepId,
  type SampleResourceType, type StarterPackId,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { isAdminRole, type AuthContext } from '../common/types.js';

type Row = Record<string, unknown>;
type Evidence = { at: Date; evidence: Record<string, unknown> } | null;
type Ctx = { workspaceId: string; userId: string | null; samples: SampleIds };
export interface SampleIds { byType: Map<SampleResourceType, Set<string>>; rows: (typeof sampleResources.$inferSelect)[] }

export const WORKSPACE_SCOPE = 'workspace';

const toDate = (v: unknown): Date | null => (v == null ? null : v instanceof Date ? v : new Date(String(v)));
const rows = async (q: ReturnType<typeof sql>): Promise<Row[]> => (await getDb().execute(q)) as unknown as Row[];
const first = async (q: ReturnType<typeof sql>): Promise<Date | null> => toDate((await rows(q))[0]?.at);
const uuidList = (ids: Set<string>): ReturnType<typeof sql> => sql`(${sql.join([...ids].map((id) => sql`${id}::uuid`), sql`, `)})`;
/** `and <column> not in (...)`, or nothing when the set is empty (NOT IN over an empty or null list matches nothing). */
const notIn = (column: ReturnType<typeof sql>, ids: Set<string> | undefined): ReturnType<typeof sql> =>
  ids && ids.size ? sql`and ${column} not in ${uuidList(ids)}` : sql``;
const earliest = (...items: { at: Date | null; evidence: Record<string, unknown> }[]): Evidence => {
  const hits = items.filter((i): i is { at: Date; evidence: Record<string, unknown> } => !!i.at);
  hits.sort((a, b) => a.at.getTime() - b.at.getTime());
  return hits[0] ?? null;
};

/** First audit event of one of these actions in the workspace (optionally by one person). */
async function firstAudit(ctx: Ctx, actions: string[], extra?: ReturnType<typeof sql>): Promise<{ at: Date | null; evidence: Record<string, unknown> }> {
  const at = await first(sql`select min(created_at) as at from audit_events
    where workspace_id = ${ctx.workspaceId} and action in (${sql.join(actions.map((a) => sql`${a}`), sql`, `)})
    ${ctx.userId ? sql`and user_id = ${ctx.userId}` : sql``} ${extra ?? sql``}`);
  return { at, evidence: { kind: 'audit', actions } };
}

/** Evidence per step: the time of the first event or row that shows it was done, or null. */
const EVIDENCE: Record<ActivationStepId, (ctx: Ctx) => Promise<Evidence>> = {
  async invite_colleague(ctx) {
    const invited = await first(sql`select min(created_at) as at from invitations where workspace_id = ${ctx.workspaceId}`);
    const joined = await first(sql`select created_at as at from memberships where workspace_id = ${ctx.workspaceId} order by created_at offset 1 limit 1`);
    const linked = await first(sql`select min(created_at) as at from invite_links where workspace_id = ${ctx.workspaceId}`);
    return earliest(
      { at: invited, evidence: { kind: 'data', table: 'invitations' } }, { at: joined, evidence: { kind: 'data', table: 'memberships' } },
      { at: linked, evidence: { kind: 'data', table: 'invite_links' } },
    );
  },
  async upload_documents(ctx) {
    // Starter-pack documents never count: they are not uploads and live in sample projects.
    const audit = await firstAudit(ctx, ['file.upload', 'project.folder_upload'], sql`and metadata->>'projectId' is not null`);
    const data = await first(sql`select min(f.created_at) as at from files f where f.workspace_id = ${ctx.workspaceId}
      and f.project_id is not null ${notIn(sql`f.id`, ctx.samples.byType.get('file'))}
      ${notIn(sql`f.project_id`, ctx.samples.byType.get('project'))}`);
    return earliest(audit, { at: data, evidence: { kind: 'data', table: 'files' } });
  },
  async ask_cited_question(ctx) {
    const at = await first(sql`select min(m.created_at) as at from messages m join threads t on t.id = m.thread_id
      where t.workspace_id = ${ctx.workspaceId} ${ctx.userId ? sql`and t.owner_id = ${ctx.userId}` : sql``}
      and m.role = 'assistant' and jsonb_array_length(m.citations) > 0`);
    return earliest({ at, evidence: { kind: 'data', table: 'messages', cited: true } });
  },
  async playbook_review(ctx) {
    return earliest(await firstAudit(ctx, ['contract.review']));
  },
  async intake_portal(ctx) {
    const at = await first(sql`select updated_at as at from intake_portals where workspace_id = ${ctx.workspaceId} and enabled`);
    return earliest({ at, evidence: { kind: 'data', table: 'intake_portals', enabled: true } });
  },
  async build_chronology(ctx) {
    const extract = await firstAudit(ctx, ['chronology.extract']);
    const own = await first(sql`select min(created_at) as at from chronologies where workspace_id = ${ctx.workspaceId}
      ${notIn(sql`id`, ctx.samples.byType.get('chronology'))}`);
    return earliest(extract, { at: own, evidence: { kind: 'data', table: 'chronologies' } });
  },
  async create_matter(ctx) {
    const at = await first(sql`select min(created_at) as at from matters where workspace_id = ${ctx.workspaceId}
      ${notIn(sql`id`, ctx.samples.byType.get('matter'))}`);
    return earliest({ at, evidence: { kind: 'data', table: 'matters' } });
  },
  async connect_word(ctx) {
    const audit = await firstAudit(ctx, ['addin.pair']);
    const session = await first(sql`select min(created_at) as at from sessions where workspace_id = ${ctx.workspaceId} and client = 'addin'
      ${ctx.userId ? sql`and user_id = ${ctx.userId}` : sql``}`);
    return earliest(audit, { at: session, evidence: { kind: 'data', table: 'sessions', client: 'addin' } });
  },
  async secure_sign_in(ctx) {
    const audit = await firstAudit(ctx, ['sso.configure', 'oidc.configure', 'auth.mfa_policy', 'auth.mfa_enrol']);
    const sso = await first(sql`select min(at) as at from (
      select updated_at as at from sso_configs where workspace_id = ${ctx.workspaceId} and enabled
      union all select updated_at as at from oidc_configs where workspace_id = ${ctx.workspaceId} and enabled) s`).catch(() => null);
    return earliest(audit, { at: sso, evidence: { kind: 'data', table: 'sso_configs' } });
  },
};

@Injectable()
export class ActivationService {
  private readonly logger = new Logger('Activation');
  constructor(private readonly audit: AuditService) {}

  async sampleIds(workspaceId: string): Promise<SampleIds> {
    const list = await getDb().select().from(sampleResources).where(eq(sampleResources.workspaceId, workspaceId));
    const byType = new Map<SampleResourceType, Set<string>>();
    for (const r of list) {
      const set = byType.get(r.resourceType) ?? new Set<string>();
      set.add(r.resourceId);
      byType.set(r.resourceType, set);
    }
    return { byType, rows: list };
  }

  /** Owners and admins share the workspace checklist; members get their own; viewers and guests have none. */
  scopeOf(auth: AuthContext): ActivationScope | null {
    if (isAdminRole(auth.role)) return 'workspace';
    if (auth.role === 'member') return 'member';
    return null;
  }

  private async checklist(auth: AuthContext, scope: ActivationScope) {
    const db = getDb();
    const scopeKey = scope === 'workspace' ? WORKSPACE_SCOPE : auth.user.id;
    await db.insert(activationChecklists).values({
      workspaceId: auth.workspace.id, scopeKey, userId: scope === 'workspace' ? null : auth.user.id,
    }).onConflictDoNothing();
    const [row] = await db.select().from(activationChecklists)
      .where(and(eq(activationChecklists.workspaceId, auth.workspace.id), eq(activationChecklists.scopeKey, scopeKey))).limit(1);
    // A member's checklist follows the workspace profile.
    if (scope === 'member') {
      const [ws] = await db.select({ profile: activationChecklists.profile }).from(activationChecklists)
        .where(and(eq(activationChecklists.workspaceId, auth.workspace.id), eq(activationChecklists.scopeKey, WORKSPACE_SCOPE))).limit(1);
      return { ...row!, profile: ws?.profile ?? row!.profile };
    }
    return row!;
  }

  /** When this checklist started: the workspace's creation, or when the member joined. */
  private async startedAt(auth: AuthContext, scope: ActivationScope): Promise<Date> {
    if (scope === 'workspace') return auth.workspace.createdAt;
    const [m] = await getDb().select({ at: memberships.createdAt }).from(memberships)
      .where(and(eq(memberships.workspaceId, auth.workspace.id), eq(memberships.userId, auth.user.id))).limit(1);
    return m?.at ?? auth.workspace.createdAt;
  }

  /** Evaluates the steps still open, records new completions (with audit events) and returns the checklist. */
  async state(auth: AuthContext): Promise<ActivationStateDTO> {
    const scope = this.scopeOf(auth);
    const samples = await this.sampleIds(auth.workspace.id);
    const packs = await this.packStates(auth.workspace.id, samples);
    const links = await this.sampleLinks(samples);
    const base = {
      canManagePacks: isAdminRole(auth.role), packs, hasSamples: samples.rows.length > 0, samples: links,
    };
    if (!scope) {
      return { scope: 'member', profile: 'in_house', orgType: null, steps: [], done: 0, total: 0, completedAt: null, dismissedAt: null, visible: false, ...base };
    }
    const db = getDb();
    let list = await this.checklist(auth, scope);
    const scopeKey = list.scopeKey;
    const defs = activationStepsFor(scope, list.profile);
    const recorded = await db.select().from(activationStepCompletions)
      .where(and(eq(activationStepCompletions.workspaceId, auth.workspace.id), eq(activationStepCompletions.scopeKey, scopeKey)));
    const done = new Map(recorded.map((r) => [r.stepId, r.completedAt]));

    const open = defs.filter((d) => !done.has(d.id));
    if (open.length) {
      const ctx: Ctx = { workspaceId: auth.workspace.id, userId: scope === 'member' ? auth.user.id : null, samples };
      const started = await this.startedAt(auth, scope);
      const found = await Promise.all(open.map(async (d) => ({ d, ev: await EVIDENCE[d.id](ctx).catch((e: Error) => { this.logger.warn(`step ${d.id}: ${e.message}`); return null; }) })));
      for (const { d, ev } of found) {
        if (!ev) continue;
        const [ins] = await db.insert(activationStepCompletions).values({
          workspaceId: auth.workspace.id, scopeKey, stepId: d.id, completedAt: ev.at, evidence: ev.evidence,
        }).onConflictDoNothing().returning();
        if (!ins) continue;
        done.set(d.id, ins.completedAt);
        await this.audit.log(auth, 'activation.step_complete', { type: 'activation', id: scopeKey }, {
          step: d.id, scope, profile: list.profile, optional: d.optional, completedAt: ins.completedAt.toISOString(),
          secondsSinceStart: Math.max(0, Math.round((ins.completedAt.getTime() - started.getTime()) / 1000)),
        });
      }
    }

    const required = defs.filter((d) => !d.optional);
    const doneCount = required.filter((d) => done.has(d.id)).length;
    if (doneCount === required.length && !list.completedAt) {
      const [upd] = await db.update(activationChecklists).set({ completedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(activationChecklists.id, list.id), sql`${activationChecklists.completedAt} is null`)).returning();
      if (upd) {
        list = { ...list, completedAt: upd.completedAt };
        const started = await this.startedAt(auth, scope);
        await this.audit.log(auth, 'activation.complete', { type: 'activation', id: scopeKey }, {
          scope, profile: list.profile, steps: [...done.keys()],
          secondsSinceStart: Math.max(0, Math.round((upd.completedAt!.getTime() - started.getTime()) / 1000)),
        });
      }
    }
    const complete = doneCount === required.length;
    return {
      scope, profile: list.profile, orgType: list.orgType ?? null,
      steps: defs.map((d) => ({
        id: d.id, optional: d.optional, done: done.has(d.id), completedAt: done.get(d.id)?.toISOString() ?? null, href: d.href, lesson: d.lesson,
      })),
      done: doneCount, total: required.length,
      completedAt: list.completedAt?.toISOString() ?? null,
      dismissedAt: list.dismissedAt?.toISOString() ?? null,
      visible: !complete && !list.dismissedAt,
      ...base,
    };
  }

  async setDismissed(auth: AuthContext, dismissed: boolean): Promise<void> {
    const scope = this.scopeOf(auth);
    if (!scope) return;
    const list = await this.checklist(auth, scope);
    await getDb().update(activationChecklists).set({
      dismissedAt: dismissed ? new Date() : null, dismissedBy: dismissed ? auth.user.id : null, updatedAt: new Date(),
    }).where(eq(activationChecklists.id, list.id));
    await this.audit.log(auth, 'activation.dismiss', { type: 'activation', id: list.scopeKey }, { scope, dismissed });
  }

  async setProfile(auth: AuthContext, profile: ActivationProfile): Promise<void> {
    const list = await this.checklist(auth, 'workspace');
    if (list.profile === profile) return;
    await getDb().update(activationChecklists).set({ profile, updatedAt: new Date() }).where(eq(activationChecklists.id, list.id));
    await this.audit.log(auth, 'activation.profile_update', { type: 'activation', id: WORKSPACE_SCOPE }, { from: list.profile, to: profile });
  }

/** First-run answer: sets the organisation type and the checklist variant it implies. */
  async setOrgType(auth: AuthContext, orgType: ActivationOrgType): Promise<void> {
    const list = await this.checklist(auth, 'workspace');
    const profile = profileForOrgType(orgType);
    await getDb().update(activationChecklists).set({ orgType, profile, updatedAt: new Date() }).where(eq(activationChecklists.id, list.id));
    await this.audit.log(auth, 'activation.org_type', { type: 'activation', id: WORKSPACE_SCOPE }, { orgType, profile, previous: list.orgType ?? null });
  }

  private async packStates(workspaceId: string, samples: SampleIds): Promise<ActivationStateDTO['packs']> {
    const loads = await getDb().select().from(starterPackLoads).where(eq(starterPackLoads.workspaceId, workspaceId));
    return STARTER_PACKS.map((id: StarterPackId) => {
      const l = loads.find((x) => x.pack === id);
      const counts: Partial<Record<SampleResourceType, number>> = {};
      for (const r of samples.rows) if (r.pack === id) counts[r.resourceType] = (counts[r.resourceType] ?? 0) + 1;
      const loaded = !!l && l.status === 'loaded';
      return { id, loaded, loadedAt: loaded ? l!.loadedAt.toISOString() : null, counts };
    });
  }

  private async sampleLinks(samples: SampleIds): Promise<ActivationStateDTO['samples']> {
    const firstOf = (type: SampleResourceType, key?: string) =>
      samples.rows.find((r) => r.resourceType === type && (!key || r.metadata?.key === key))?.resourceId ?? null;
    const fileIds = samples.byType.get('file');
    let filesReady = 0;
    if (fileIds?.size) {
      const r = await rows(sql`select count(*)::int as n from files where id in ${uuidList(fileIds)} and status = 'ready'`);
      filesReady = Number(r[0]?.n ?? 0);
    }
    return {
      projectId: firstOf('project'), filesReady, filesTotal: fileIds?.size ?? 0,
      contractId: firstOf('contract', 'nda') ?? firstOf('contract'), matterId: firstOf('matter'), chronologyId: firstOf('chronology'),
    };
  }
}
