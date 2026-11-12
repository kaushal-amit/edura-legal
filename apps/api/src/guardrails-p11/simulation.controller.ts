// Phase 11 — B5: agent simulation. Test sets per custom agent / workflow, simulation runs queued on the worker (eval
// queue, action 'simulation'), results with pass rate, version comparison and cost.
import { BadRequestException, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { Feature } from '../common/features.js';
import type { z } from 'zod';
import { agentTestSets, and, desc, eq, getDb, inArray, lt, simulationResults, simulationRuns, users } from '@edura/db';
import { enqueueEval } from '@edura/queue';
import {
  SaveTestSetSchema, StartSimulationSchema,
  type SimulationResultDTO, type SimulationRunDTO, type SimulationVersionSummaryDTO, type TestSetDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { GuardrailTargets, type TargetType } from './targets.js';

type SetRow = typeof agentTestSets.$inferSelect;
type SimRow = typeof simulationRuns.$inferSelect;
type ResultRow = typeof simulationResults.$inferSelect;

const kindToType = (kind: string): TargetType => {
  if (kind === 'agents') return 'custom_agent';
  if (kind === 'workflows') return 'workflow';
  throw new BadRequestException('Unknown target');
};

function resultDto(r: ResultRow): SimulationResultDTO {
  return {
    id: r.id, caseId: r.caseId, caseName: r.caseName, version: r.version, status: r.status, runId: r.agentRunId,
    passed: r.passed, score: r.score, guardrailStatus: r.guardrailStatus as SimulationResultDTO['guardrailStatus'], guardrails: r.guardrails,
    judge: r.judge ?? null, sideEffects: r.sideEffects, outputExcerpt: r.outputExcerpt, credits: Number(r.credits ?? 0), durationMs: r.durationMs, error: r.error,
  };
}

@Controller('simulations')
@Feature('agent_simulation') // Phase 11: preview feature (terms accepted + switched on in Settings → Features)
export class SimulationController {
  constructor(private readonly targets: GuardrailTargets, private readonly access: AccessService, private readonly audit: AuditService) {}

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, list));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Every project and file a case names must be readable by the person saving it. */
  private async assertCases(auth: AuthContext, body: z.infer<typeof SaveTestSetSchema>): Promise<void> {
    for (const c of body.cases) await this.access.assertContext(auth, { sources: [], projectIds: c.projectIds, fileIds: c.fileIds });
  }

  private async setDtos(auth: AuthContext, rows: SetRow[]): Promise<TestSetDTO[]> {
    const names = await this.names(rows.map((r) => r.createdBy));
    const ids = rows.map((r) => r.id);
    const runs = ids.length ? await getDb().select().from(simulationRuns).where(inArray(simulationRuns.testSetId, ids)).orderBy(desc(simulationRuns.createdAt)) : [];
    return rows.map((r) => {
      const last = runs.find((x) => x.testSetId === r.id);
      const rates = (last?.summary.versions ?? []).map((v) => v.passRate).filter((x): x is number => typeof x === 'number');
      return {
        id: r.id, targetType: r.targetType, targetId: r.targetId, name: r.name, description: r.description, cases: r.cases, passScore: r.passScore,
        createdByName: r.createdBy ? names.get(r.createdBy) ?? null : null, updatedAt: iso(r.updatedAt),
        lastRun: last ? { id: last.id, status: last.status, passRate: rates.length ? rates[0]! : null, createdAt: iso(last.createdAt) } : null,
      };
    });
  }

  private async loadSet(auth: AuthContext, id: string, need: 'view' | 'edit'): Promise<SetRow> {
    assertUuid(id, 'Test set');
    const [row] = await getDb().select().from(agentTestSets).where(and(eq(agentTestSets.id, id), eq(agentTestSets.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Test set not found');
    await this.targets.load(auth, row.targetType, row.targetId, need);
    return row;
  }

  // ───────────── test sets ─────────────

  @Get(':kind/:id/test-sets')
  async list(@Auth() auth: AuthContext, @Param('kind') kind: string, @Param('id') id: string): Promise<TestSetDTO[]> {
    const t = await this.targets.load(auth, kindToType(kind), id, 'edit');
    const rows = await getDb().select().from(agentTestSets)
      .where(and(eq(agentTestSets.workspaceId, auth.workspace.id), eq(agentTestSets.targetType, t.type), eq(agentTestSets.targetId, t.id)))
      .orderBy(desc(agentTestSets.updatedAt));
    return this.setDtos(auth, rows);
  }

  @Post(':kind/:id/test-sets')
  async create(@Auth() auth: AuthContext, @Param('kind') kind: string, @Param('id') id: string, @ZBody(SaveTestSetSchema) body: z.infer<typeof SaveTestSetSchema>): Promise<TestSetDTO> {
    const t = await this.targets.load(auth, kindToType(kind), id, 'edit');
    await this.assertCases(auth, body);
    const [row] = await getDb().insert(agentTestSets).values({
      workspaceId: auth.workspace.id, targetType: t.type, targetId: t.id, name: body.name, description: body.description, cases: body.cases,
      passScore: body.passScore, createdBy: auth.user.id, updatedBy: auth.user.id,
    }).returning();
    await this.audit.log(auth, 'simulation.test_set_save', { type: t.type, id: t.id }, { testSetId: row!.id, cases: body.cases.length, op: 'create' });
    return (await this.setDtos(auth, [row!]))[0]!;
  }

  @Patch('test-sets/:setId')
  async update(@Auth() auth: AuthContext, @Param('setId') setId: string, @ZBody(SaveTestSetSchema) body: z.infer<typeof SaveTestSetSchema>): Promise<TestSetDTO> {
    const set = await this.loadSet(auth, setId, 'edit');
    await this.assertCases(auth, body);
    const [row] = await getDb().update(agentTestSets).set({
      name: body.name, description: body.description, cases: body.cases, passScore: body.passScore, updatedBy: auth.user.id, updatedAt: new Date(),
    }).where(eq(agentTestSets.id, set.id)).returning();
    await this.audit.log(auth, 'simulation.test_set_save', { type: set.targetType, id: set.targetId }, { testSetId: set.id, cases: body.cases.length, op: 'update' });
    return (await this.setDtos(auth, [row!]))[0]!;
  }

  @Delete('test-sets/:setId')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('setId') setId: string): Promise<void> {
    const set = await this.loadSet(auth, setId, 'edit');
    await getDb().delete(agentTestSets).where(eq(agentTestSets.id, set.id));
    await this.audit.log(auth, 'simulation.test_set_delete', { type: set.targetType, id: set.targetId }, { testSetId: set.id, name: set.name });
  }

  // ───────────── simulation runs ─────────────

  @Get('test-sets/:setId/runs')
  async runs(@Auth() auth: AuthContext, @Param('setId') setId: string): Promise<SimulationRunDTO[]> {
    const set = await this.loadSet(auth, setId, 'edit');
    const rows = await getDb().select().from(simulationRuns).where(eq(simulationRuns.testSetId, set.id)).orderBy(desc(simulationRuns.createdAt)).limit(20);
    const names = await this.names(rows.map((r) => r.createdBy));
    return rows.map((r) => this.runDto(r, [], null, names));
  }

  /** Queues a simulation of every case against the chosen versions (default: draft, plus the published version). */
  @Post('runs')
  @HttpCode(202)
  async start(@Auth() auth: AuthContext, @ZBody(StartSimulationSchema) body: z.infer<typeof StartSimulationSchema>): Promise<SimulationRunDTO> {
    this.targets.assertMayRun(auth);
    const set = await this.loadSet(auth, body.testSetId, 'edit');
    const t = await this.targets.load(auth, set.targetType, set.targetId, 'edit');
    const db = getDb();
    const [busy] = await db.select({ id: simulationRuns.id }).from(simulationRuns)
      .where(and(eq(simulationRuns.testSetId, set.id), inArray(simulationRuns.status, ['queued', 'running']))).limit(1);
    if (busy) throw new ConflictException('A simulation of this test set is already running');
    let versions: number[];
    const contexts: Record<string, { sources: string[]; projectIds: string[]; fileIds: string[] }> = {};
    if (t.type === 'custom_agent') {
      if (t.row.archived) throw new ConflictException('This agent is archived');
      const approved = ai().customAgentMeta(t.row).approvedVersion;
      versions = body.versions?.length ? [...new Set(body.versions)]
        : [t.row.version, ...(typeof approved === 'number' && approved > 0 && approved !== t.row.version ? [approved] : [])];
      const enabled = auth.workspace.settings?.enabledSources ?? [];
      for (const v of versions) {
        const config = ai().customAgentConfigAt(t.row, v);
        if (!config) throw new BadRequestException(`Version ${v} of this agent is not available`);
        // The agent's knowledge, filtered to what the person starting the simulation can read (as for a normal run).
        const { refs } = await ai().filterCustomAgentKnowledge({
          workspaceId: auth.workspace.id, userId: auth.user.id, ownerId: t.row.ownerId,
          refs: { projectIds: config.knowledge.projectIds, fileIds: config.knowledge.fileIds },
        });
        contexts[String(v)] = { sources: config.knowledge.sources.filter((s) => enabled.includes(s)), ...refs };
      }
    } else {
      if (body.versions?.length && body.versions.some((v) => v !== t.row.version)) throw new BadRequestException('Workflows can only be simulated at their current version');
      versions = [t.row.version];
    }
    // Simulations consume AI credits like normal runs: refuse up front when none are left.
    const guard = (ai() as unknown as { creditGuard?: (c: Record<string, unknown>) => Promise<void> }).creditGuard;
    if (guard) await guard({ workspaceId: auth.workspace.id, userId: auth.user.id, feature: 'simulation', tier: 'standard', task: 'agent_analyze' });
    const [sim] = await db.insert(simulationRuns).values({
      workspaceId: auth.workspace.id, testSetId: set.id, targetType: t.type, targetId: t.id, versions, cases: set.cases, passScore: set.passScore,
      contexts, status: 'queued', createdBy: auth.user.id,
    }).returning();
    await db.insert(simulationResults).values(versions.flatMap((v) => set.cases.map((c) => ({
      simulationRunId: sim!.id, caseId: c.id, caseName: c.name, version: v, status: 'pending' as const,
    }))));
    await enqueueEval({ action: 'simulation', runId: sim!.id });
    await this.audit.log(auth, 'simulation.run', { type: t.type, id: t.id }, { simulationRunId: sim!.id, testSetId: set.id, versions, cases: set.cases.length, op: 'start' });
    return this.get(auth, sim!.id);
  }

  @Get('runs/:simId')
  async get(@Auth() auth: AuthContext, @Param('simId') simId: string): Promise<SimulationRunDTO> {
    const sim = await this.loadSim(auth, simId);
    const db = getDb();
    const results = await db.select().from(simulationResults).where(eq(simulationResults.simulationRunId, sim.id));
    const [prev] = await db.select().from(simulationRuns)
      .where(and(eq(simulationRuns.testSetId, sim.testSetId), eq(simulationRuns.status, 'completed'), lt(simulationRuns.createdAt, sim.createdAt)))
      .orderBy(desc(simulationRuns.createdAt)).limit(1);
    const baseline = prev ? {
      runId: prev.id, createdAt: iso(prev.createdAt), versions: prev.versions,
      results: (await db.select({ caseId: simulationResults.caseId, version: simulationResults.version, passed: simulationResults.passed, score: simulationResults.score })
        .from(simulationResults).where(eq(simulationResults.simulationRunId, prev.id))),
    } : null;
    const names = await this.names([sim.createdBy]);
    const order = new Map(sim.cases.map((c, i) => [c.id, i]));
    results.sort((a, b) => (order.get(a.caseId) ?? 0) - (order.get(b.caseId) ?? 0) || b.version - a.version);
    let dto = this.runDto(sim, results, baseline, names);
    // While it runs, the summary is computed live from the results so far.
    if (sim.status === 'queued' || sim.status === 'running') {
      dto = { ...dto, summary: ai().summarizeSimulation(results, sim.versions, await ai().simulationVersionLabels(sim)) };
    }
    return dto;
  }

  @Post('runs/:simId/cancel')
  @HttpCode(200)
  async cancel(@Auth() auth: AuthContext, @Param('simId') simId: string): Promise<SimulationRunDTO> {
    const sim = await this.loadSim(auth, simId);
    if (sim.status !== 'queued' && sim.status !== 'running') throw new ConflictException('This simulation has finished');
    const db = getDb();
    await db.update(simulationRuns).set({ status: 'cancelled', finishedAt: new Date() }).where(eq(simulationRuns.id, sim.id));
    await db.update(simulationResults).set({ status: 'error', error: 'Cancelled', updatedAt: new Date() })
      .where(and(eq(simulationResults.simulationRunId, sim.id), eq(simulationResults.status, 'pending')));
    await this.audit.log(auth, 'simulation.cancel', { type: sim.targetType, id: sim.targetId }, { simulationRunId: sim.id });
    return this.get(auth, sim.id);
  }

  private async loadSim(auth: AuthContext, simId: string): Promise<SimRow> {
    assertUuid(simId, 'Simulation');
    const [sim] = await getDb().select().from(simulationRuns).where(and(eq(simulationRuns.id, simId), eq(simulationRuns.workspaceId, auth.workspace.id))).limit(1);
    if (!sim) throw new NotFoundException('Simulation not found');
    await this.targets.load(auth, sim.targetType, sim.targetId, 'edit');
    return sim;
  }

  private runDto(sim: SimRow, results: ResultRow[], baseline: SimulationRunDTO['baseline'], names: Map<string, string>): SimulationRunDTO {
    const summary = sim.summary?.versions ? sim.summary : { versions: [] as SimulationVersionSummaryDTO[], credits: 0, costUsd: 0 };
    return {
      id: sim.id, testSetId: sim.testSetId, targetType: sim.targetType, targetId: sim.targetId, status: sim.status, versions: sim.versions,
      summary, results: results.map(resultDto), baseline, error: sim.error,
      createdByName: sim.createdBy ? names.get(sim.createdBy) ?? null : null,
      createdAt: iso(sim.createdAt), startedAt: sim.startedAt ? iso(sim.startedAt) : null, finishedAt: sim.finishedAt ? iso(sim.finishedAt) : null,
    };
  }
}
