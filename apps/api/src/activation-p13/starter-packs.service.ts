// Phase 13 — A1: starter packs. Loading creates clearly labelled sample content with the existing building blocks
// (Vault project and files, playbooks, contracts, intake request types and portal text, workflow pins, a matter from a
// built-in template, a chronology) and records every resource in sample_resources, the `sample` tag. Loading twice
// creates nothing new; "Remove sample content" deletes exactly what was recorded. No model calls: the content is
// pre-written, and ingestion and embedding run as for any upload.
import { Injectable, Logger } from '@nestjs/common';
import {
  and, chronologies, chronologySources, contracts, eq, files, getDb, inArray, intakePortals, intakeRequestTypes, isNull, matterPhases,
  matterTemplates, matters, or, playbookRules, playbooks, projects, sampleResources, sql, starterPackLoads, tasks, workflowPins, workflows,
} from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import type { SampleResourceType, StarterPackId } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import type { AuthContext } from '../common/types.js';
import { ensurePortal } from '../intake/intake.service.js';
import { dueFromOffset } from '../matters/matters.controller.js';
import { STARTER_PACK_CONTENT, type SamplePlaybook } from './sample-content.js';

type Counts = Partial<Record<SampleResourceType, number>>;
const STALE_LOAD_MS = 10 * 60 * 1000;

@Injectable()
export class StarterPacksService {
  private readonly logger = new Logger('StarterPacks');
  constructor(private readonly audit: AuditService) {}

  /**
   * Loads a pack once. Returns created=false when it is already loaded (or another request is loading it right now).
   * A load interrupted by a crash can be retried after ten minutes.
   */
  async load(auth: AuthContext, pack: StarterPackId): Promise<{ created: boolean; counts: Counts }> {
    const db = getDb();
    const ws = auth.workspace.id;
    const [claimed] = await db.insert(starterPackLoads).values({ workspaceId: ws, pack, status: 'loading', loadedBy: auth.user.id })
      .onConflictDoUpdate({
        target: [starterPackLoads.workspaceId, starterPackLoads.pack],
        set: { status: 'loading', loadedBy: auth.user.id, loadedAt: new Date(), removedAt: null },
        setWhere: sql`${starterPackLoads.status} = 'removed' or (${starterPackLoads.status} = 'loading' and ${starterPackLoads.loadedAt} < ${new Date(Date.now() - STALE_LOAD_MS).toISOString()}::timestamptz)`,
      }).returning();
    if (!claimed) return { created: false, counts: await this.counts(ws, pack) };

    const counts: Counts = {};
    try {
      await this.create(auth, pack, counts);
    } catch (err) {
      this.logger.error(`starter pack ${pack} failed for ${ws}: ${(err as Error).message}`);
      await this.removeRecorded(auth, (r) => r.pack === pack).catch(() => undefined);
      await db.update(starterPackLoads).set({ status: 'removed', removedAt: new Date() })
        .where(and(eq(starterPackLoads.workspaceId, ws), eq(starterPackLoads.pack, pack)));
      throw err;
    }
    await db.update(starterPackLoads).set({ status: 'loaded' }).where(and(eq(starterPackLoads.workspaceId, ws), eq(starterPackLoads.pack, pack)));
    await this.audit.log(auth, 'starter_pack.load', { type: 'starter_pack', id: pack }, { pack, counts });
    return { created: true, counts };
  }

  /** Removes every sample resource in the workspace (all packs) and marks the packs as removed. */
  async removeAll(auth: AuthContext): Promise<Counts> {
    const removed = await this.removeRecorded(auth, () => true);
    await getDb().update(starterPackLoads).set({ status: 'removed', removedAt: new Date() })
      .where(eq(starterPackLoads.workspaceId, auth.workspace.id));
    await this.audit.log(auth, 'starter_pack.remove', { type: 'starter_pack', id: 'all' }, { removed });
    return removed;
  }

  private async counts(workspaceId: string, pack: StarterPackId): Promise<Counts> {
    const list = await getDb().select({ t: sampleResources.resourceType }).from(sampleResources)
      .where(and(eq(sampleResources.workspaceId, workspaceId), eq(sampleResources.pack, pack)));
    const out: Counts = {};
    for (const r of list) out[r.t] = (out[r.t] ?? 0) + 1;
    return out;
  }

  private async record(auth: AuthContext, pack: StarterPackId, type: SampleResourceType, id: string, counts: Counts, metadata: Record<string, unknown> = {}): Promise<void> {
    await getDb().insert(sampleResources).values({ workspaceId: auth.workspace.id, pack, resourceType: type, resourceId: id, metadata }).onConflictDoNothing();
    counts[type] = (counts[type] ?? 0) + 1;
  }

  private async create(auth: AuthContext, pack: StarterPackId, counts: Counts): Promise<void> {
    const db = getDb();
    const ws = auth.workspace.id;
    const content = STARTER_PACK_CONTENT[pack];
    const tag = { sample: true, starterPack: pack };

    // 1. Vault project with the sample documents (ingested and embedded by the worker like any upload).
    const [project] = await db.insert(projects).values({
      workspaceId: ws, ownerId: auth.user.id, name: content.project.name, description: content.project.description,
    }).returning();
    await this.record(auth, pack, 'project', project!.id, counts);
    const fileIds = new Map<string, string>();
    for (const doc of content.documents) {
      const row = await retrieval().saveUpload({
        workspaceId: ws, userId: auth.user.id, projectId: project!.id, folderId: null, threadId: null,
        name: doc.name, mimeType: 'text/plain', buffer: Buffer.from(doc.text, 'utf8'),
      });
      fileIds.set(doc.key, row.id);
      await this.record(auth, pack, 'file', row.id, counts, { key: doc.key });
      await enqueueIngest({ fileId: row.id }).catch((e: Error) => this.logger.error(`ingest not queued for ${row.id}: ${e.message}`));
    }

    // 2. Playbooks (shared by both packs: a playbook another pack already created is reused, not duplicated).
    const playbookIds = new Map<SamplePlaybook['key'], string>();
    const existing = await db.select({ id: sampleResources.resourceId, metadata: sampleResources.metadata }).from(sampleResources)
      .where(and(eq(sampleResources.workspaceId, ws), eq(sampleResources.resourceType, 'playbook')));
    for (const p of content.playbooks) {
      const reuse = existing.find((e) => e.metadata?.key === p.key);
      if (reuse) { playbookIds.set(p.key, reuse.id); continue; }
      const [row] = await db.insert(playbooks).values({
        workspaceId: ws, ownerId: auth.user.id, name: p.name, description: p.description, contractType: p.contractType,
        partySide: p.partySide, published: true, metadata: tag,
      }).returning();
      await db.insert(playbookRules).values(p.rules.map((r, i) => ({
        playbookId: row!.id, ordinal: i, title: r.title, standardPosition: r.standardPosition, fallbackPositions: r.fallbackPositions,
        redFlags: r.redFlags, guidance: r.guidance, severity: r.severity,
      })));
      playbookIds.set(p.key, row!.id);
      await this.record(auth, pack, 'playbook', row!.id, counts, { key: p.key });
    }

    // 3. Contracts in the Contracts list (not reviewed: running the review is a checklist step).
    for (const doc of content.documents) {
      if (!doc.contract) continue;
      const c = await ai().createContractFromFile({
        workspaceId: ws, ownerId: auth.user.id, fileId: fileIds.get(doc.key)!, projectId: project!.id, matterId: null,
        playbookId: doc.contract.playbook ? playbookIds.get(doc.contract.playbook) ?? null : null,
        title: doc.contract.title, counterparty: doc.contract.counterparty, contractType: doc.contract.contractType,
        metadata: { ...tag, detectedBy: 'starter_pack' }, versionNote: 'Sample content', createdBy: auth.user.id,
      });
      await this.record(auth, pack, 'contract', c.id, counts, { key: doc.key });
    }

    // 4. Intake request types and the portal's text (the portal is not switched on: publishing it stays a decision).
    if (content.intakeTypes.length) {
      const [{ n }] = (await db.execute(sql`select coalesce(max(sort_order), 0)::int as n from intake_request_types where workspace_id = ${ws}`)) as unknown as [{ n: number }];
      let order = Number(n) + 1;
      for (const t of content.intakeTypes) {
        const playbookId = t.route.playbook ? playbookIds.get(t.route.playbook) ?? null : null;
        const [row] = await db.insert(intakeRequestTypes).values({
          workspaceId: ws, name: t.name, description: t.description, fields: t.fields, public: true,
          route: { kind: t.route.kind, ...(playbookId ? { playbookId } : {}), autoRun: t.route.autoRun ?? false },
          slaHours: t.slaHours, sortOrder: order++, metadata: tag,
        }).returning();
        await this.record(auth, pack, 'intake_type', row!.id, counts);
      }
    }
    if (content.portal) {
      const portal = await ensurePortal(ws);
      // Only a portal nobody has written yet gets the sample text; the old text is kept to restore on removal.
      if (!portal.intro.trim() && portal.title === 'Request help from Legal') {
        await db.update(intakePortals).set({ title: content.portal.title, intro: content.portal.intro, updatedAt: new Date() })
          .where(eq(intakePortals.workspaceId, ws));
        await this.record(auth, pack, 'intake_portal', ws, counts, {
          previous: { title: portal.title, intro: portal.intro }, applied: content.portal,
        });
      }
    }

    // 5. Pinned built-in workflows (a workflow already pinned stays the workspace's own pin).
    const wfs = await db.select({ id: workflows.id, name: workflows.name }).from(workflows)
      .where(and(isNull(workflows.workspaceId), inArray(workflows.name, content.workflows)));
    for (const name of content.workflows) {
      const wf = wfs.find((w) => w.name === name);
      if (!wf) continue;
      const [pin] = await db.insert(workflowPins).values({ workspaceId: ws, workflowId: wf.id, pinnedBy: auth.user.id }).onConflictDoNothing().returning();
      if (pin) await this.record(auth, pack, 'workflow_pin', wf.id, counts);
    }

    // 6. A matter from a built-in template, linked to the sample project.
    const [tpl] = await db.select().from(matterTemplates).where(and(isNull(matterTemplates.workspaceId), eq(matterTemplates.name, content.matter.template))).limit(1);
    const [matter] = await db.insert(matters).values({
      workspaceId: ws, ownerId: auth.user.id, name: content.matter.name, clientName: content.matter.clientName,
      description: content.matter.description, templateId: tpl?.id ?? null, projectId: project!.id, metadata: tag,
    }).returning();
    await this.record(auth, pack, 'matter', matter!.id, counts);
    const phasesDef = tpl?.definition.phases.length ? tpl.definition.phases : [{ id: 'general', title: 'General', tasks: [] }];
    const phaseRows = await db.insert(matterPhases).values(phasesDef.map((p, i) => ({
      matterId: matter!.id, ordinal: i, title: p.title, status: i === 0 ? 'active' as const : 'not_started' as const,
    }))).returning();
    const wfNames = [...new Set(phasesDef.flatMap((p) => p.tasks).map((t) => t.workflowName?.toLowerCase()).filter((x): x is string => !!x))];
    const wfByName = new Map<string, string>();
    if (wfNames.length) {
      const list = await db.select({ id: workflows.id, name: workflows.name }).from(workflows)
        .where(and(or(isNull(workflows.workspaceId), eq(workflows.workspaceId, ws)), inArray(sql`lower(${workflows.name})`, wfNames)));
      for (const w of list) wfByName.set(w.name.toLowerCase(), w.id);
    }
    const start = new Date();
    const taskValues = phasesDef.flatMap((p, pi) => p.tasks.map((t, ti) => ({
      workspaceId: ws, matterId: matter!.id, phaseId: phaseRows[pi]!.id, ordinal: ti, title: t.title, description: t.description ?? '',
      assigneeType: t.assigneeType, assigneeUserId: t.assigneeType === 'user' ? auth.user.id : null,
      workflowId: t.assigneeType === 'agent' && t.workflowName ? wfByName.get(t.workflowName.toLowerCase()) ?? null : null,
      reviewGate: !!t.reviewGate, reviewerId: t.reviewGate ? auth.user.id : null, dueDate: dueFromOffset(start, t.dueOffsetDays),
      createdBy: auth.user.id, metadata: { templateTaskId: t.id, sample: true, ...(t.workflowName ? { workflowName: t.workflowName } : {}) },
    })));
    if (taskValues.length) await db.insert(tasks).values(taskValues);

    // 7. A chronology over the sample record (facts are extracted when someone presses Extract: that is a model call).
    if (content.chronology) {
      const [c] = await db.insert(chronologies).values({
        workspaceId: ws, ownerId: auth.user.id, name: content.chronology.name, description: content.chronology.description,
        perspective: content.chronology.perspective, matterId: matter!.id, projectId: project!.id, status: 'idle',
        metadata: { factsVersion: 0, drafts: [], ...tag },
      }).returning();
      const ids = content.chronology.documents.map((k) => fileIds.get(k)).filter((x): x is string => !!x);
      if (ids.length) await db.insert(chronologySources).values(ids.map((fileId) => ({ chronologyId: c!.id, fileId, status: 'pending' as const })));
      await this.record(auth, pack, 'chronology', c!.id, counts);
    }
  }

  /** Deletes the recorded sample resources that match, dependants first. Content people added is kept. */
  private async removeRecorded(auth: AuthContext, match: (r: typeof sampleResources.$inferSelect) => boolean): Promise<Counts> {
    const db = getDb();
    const ws = auth.workspace.id;
    const list = (await db.select().from(sampleResources).where(eq(sampleResources.workspaceId, ws))).filter(match);
    const ids = (t: SampleResourceType) => list.filter((r) => r.resourceType === t).map((r) => r.resourceId);
    const removed: Counts = {};
    const done = (t: SampleResourceType, n: number) => { if (n) removed[t] = (removed[t] ?? 0) + n; };

    if (ids('contract').length) done('contract', (await db.delete(contracts).where(and(eq(contracts.workspaceId, ws), inArray(contracts.id, ids('contract')))).returning({ id: contracts.id })).length);
    if (ids('chronology').length) done('chronology', (await db.delete(chronologies).where(and(eq(chronologies.workspaceId, ws), inArray(chronologies.id, ids('chronology')))).returning({ id: chronologies.id })).length);
    if (ids('matter').length) done('matter', (await db.delete(matters).where(and(eq(matters.workspaceId, ws), inArray(matters.id, ids('matter')))).returning({ id: matters.id })).length);
    if (ids('intake_type').length) done('intake_type', (await db.delete(intakeRequestTypes).where(and(eq(intakeRequestTypes.workspaceId, ws), inArray(intakeRequestTypes.id, ids('intake_type')))).returning({ id: intakeRequestTypes.id })).length);
    for (const r of list.filter((x) => x.resourceType === 'intake_portal')) {
      const prev = (r.metadata?.previous ?? {}) as { title?: string; intro?: string };
      const applied = (r.metadata?.applied ?? {}) as { title?: string; intro?: string };
      // Text someone edited since is theirs: it stays.
      const n = (await db.update(intakePortals).set({ title: prev.title ?? 'Request help from Legal', intro: prev.intro ?? '', updatedAt: new Date() })
        .where(and(eq(intakePortals.workspaceId, ws), eq(intakePortals.title, applied.title ?? ''), eq(intakePortals.intro, applied.intro ?? '')))
        .returning({ ws: intakePortals.workspaceId })).length;
      done('intake_portal', n || 1);
    }
    if (ids('workflow_pin').length) done('workflow_pin', (await db.delete(workflowPins).where(and(eq(workflowPins.workspaceId, ws), inArray(workflowPins.workflowId, ids('workflow_pin')))).returning({ id: workflowPins.workflowId })).length);
    if (ids('playbook').length) done('playbook', (await db.delete(playbooks).where(and(eq(playbooks.workspaceId, ws), inArray(playbooks.id, ids('playbook')))).returning({ id: playbooks.id })).length);
    // Files: through retrieval so the encrypted originals are deleted from storage too.
    const sampleFiles = ids('file').length
      ? await db.select({ id: files.id }).from(files).where(and(eq(files.workspaceId, ws), inArray(files.id, ids('file'))))
      : [];
    for (const f of sampleFiles) await retrieval().deleteFile(f.id);
    done('file', sampleFiles.length);
    for (const projectId of ids('project')) {
      const [other] = await db.select({ id: files.id }).from(files).where(eq(files.projectId, projectId)).limit(1);
      if (other) continue; // someone added their own documents: the project stays
      try {
        done('project', (await db.delete(projects).where(and(eq(projects.workspaceId, ws), eq(projects.id, projectId))).returning({ id: projects.id })).length);
      } catch (err) {
        // Something else still points at it (e.g. a review grid): send it to the recycle bin instead.
        this.logger.warn(`sample project ${projectId} kept in the recycle bin: ${(err as Error).message}`);
        await db.update(projects).set({ deletedAt: new Date(), deletedBy: auth.user.id }).where(eq(projects.id, projectId));
        done('project', 1);
      }
    }
    if (list.length) await db.delete(sampleResources).where(and(eq(sampleResources.workspaceId, ws), inArray(sampleResources.id, list.map((r) => r.id))));
    return removed;
  }
}
