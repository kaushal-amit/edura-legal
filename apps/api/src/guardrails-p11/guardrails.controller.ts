// Phase 11 — B5: guardrail configuration (workspace defaults, per custom agent, per workflow) and the guardrail results
// of runs (the run page chips and run-history summaries).
import { BadRequestException, Controller, Get, Param, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { agentRuns, agentSteps, and, asc, eq, getDb, guardrailChecks, inArray, users } from '@edura/db';
import {
  DLP_DETECTORS, EMPTY_GUARDRAIL_CONFIG, GuardrailConfigSchema,
  type GuardrailConfig, type GuardrailEvaluationDTO, type GuardrailPolicyDTO, type GuardrailTargetType, type RunGuardrailSummaryDTO,
  type RunGuardrailsDTO, type SandboxSideEffectDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, Roles, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { GuardrailTargets, type TargetType } from './targets.js';

/** Problems a schema cannot see: invalid banned-phrase patterns and unknown PII detectors. */
export function guardrailConfigProblems(config: GuardrailConfig): string[] {
  const problems: string[] = [];
  const known = new Set<string>(DLP_DETECTORS);
  for (const v of config.validators) {
    if (v.kind === 'banned_phrases') {
      for (const p of v.patterns) if (!ai().compileBannedPattern(p)) problems.push(`Validator "${v.id}": the pattern /${p}/ is not a valid regular expression (or matches empty text)`);
      if (!v.phrases.length && !v.patterns.length) problems.push(`Validator "${v.id}": add at least one phrase or pattern`);
    }
    if (v.kind === 'pii') for (const d of v.detectors) if (!known.has(d)) problems.push(`Validator "${v.id}": unknown detector "${d}"`);
    if (v.kind === 'length' && v.minWords !== undefined && v.maxWords !== undefined && v.minWords > v.maxWords) problems.push(`Validator "${v.id}": the minimum is above the maximum`);
    if (v.kind === 'length' && v.minWords === undefined && v.maxWords === undefined) problems.push(`Validator "${v.id}": set a minimum or a maximum`);
  }
  return problems;
}

@Controller('guardrails')
export class GuardrailsController {
  constructor(private readonly targets: GuardrailTargets, private readonly access: AccessService, private readonly audit: AuditService) {}

  private async dto(auth: AuthContext, type: GuardrailTargetType, id: string | null, canEdit: boolean): Promise<GuardrailPolicyDTO> {
    const [row, defaultsRow] = await Promise.all([
      ai().guardrailPolicyRow(auth.workspace.id, type, id),
      type === 'workspace' ? Promise.resolve(null) : ai().guardrailPolicyRow(auth.workspace.id, 'workspace', null),
    ]);
    const config = (row && ai().parseGuardrailConfig(row.config)) ?? EMPTY_GUARDRAIL_CONFIG;
    const defaults = type === 'workspace' ? config : (defaultsRow && ai().parseGuardrailConfig(defaultsRow.config)) ?? EMPTY_GUARDRAIL_CONFIG;
    const effective = type === 'workspace'
      ? ai().mergeGuardrails(config, null).validators.map((v) => ({ ...v, source: 'workspace' as const }))
      : ai().mergeGuardrails(defaults, config).validators;
    let updatedByName: string | null = null;
    if (row?.updatedBy) {
      const [u] = await getDb().select({ name: users.name }).from(users).where(eq(users.id, row.updatedBy)).limit(1);
      updatedByName = u?.name ?? null;
    }
    return { targetType: type, targetId: id, config, defaults, effective, canEdit, updatedAt: row ? iso(row.updatedAt) : null, updatedByName };
  }

  private async save(auth: AuthContext, type: GuardrailTargetType, id: string | null, body: GuardrailConfig, name: string): Promise<void> {
    const problems = guardrailConfigProblems(body);
    if (problems.length) throw new BadRequestException(problems.slice(0, 5).join('; '));
    await ai().saveGuardrailConfig({ workspaceId: auth.workspace.id, type, id, config: body, userId: auth.user.id });
    await this.audit.log(auth, 'guardrails.update', id ? { type, id } : { type: 'workspace', id: auth.workspace.id }, {
      name, enabled: body.enabled, scope: body.scope, inheritDefaults: body.inheritDefaults,
      validators: body.validators.map((v) => ({ id: v.id, kind: v.kind, policy: v.policy, enabled: v.enabled })),
    });
  }

  // ───────────── workspace defaults (admins edit; members read) ─────────────

  @Get('defaults')
  async defaults(@Auth() auth: AuthContext): Promise<GuardrailPolicyDTO> {
    return this.dto(auth, 'workspace', null, isAdminRole(auth.role));
  }

  @Put('defaults')
  @Roles('owner', 'admin')
  async saveDefaults(@Auth() auth: AuthContext, @ZBody(GuardrailConfigSchema) body: z.infer<typeof GuardrailConfigSchema>): Promise<GuardrailPolicyDTO> {
    await this.save(auth, 'workspace', null, body, 'Workspace defaults');
    return this.dto(auth, 'workspace', null, true);
  }

  // ───────────── run results ─────────────

  /** Guardrail evaluations of a run, and (simulation runs) what the sandbox stopped. */
  @Get('runs/:runId')
  async run(@Auth() auth: AuthContext, @Param('runId') runId: string): Promise<RunGuardrailsDTO> {
    const run = await this.access.agentRun(auth, runId);
    const db = getDb();
    const checks = await db.select().from(guardrailChecks).where(eq(guardrailChecks.runId, run.id)).orderBy(asc(guardrailChecks.createdAt));
    const evaluations: GuardrailEvaluationDTO[] = checks.map((c) => ({
      id: c.id, runId: c.runId, planStepId: c.planStepId, stepTitle: c.stepTitle, attempt: c.attempt, status: c.status, outcome: c.outcome,
      results: c.results, createdAt: iso(c.createdAt),
    }));
    const sandbox = !!ai().simulationLinkOf(run.context);
    let sideEffects: SandboxSideEffectDTO[] = [];
    if (sandbox) {
      const rows = await db.select({ planStepId: agentSteps.planStepId, label: agentSteps.label, input: agentSteps.input, output: agentSteps.output })
        .from(agentSteps).where(and(eq(agentSteps.runId, run.id), eq(agentSteps.kind, 'sandbox'))).orderBy(asc(agentSteps.ordinal));
      sideEffects = rows.map((r) => ({
        kind: ((r.input as { effect?: string } | null)?.effect ?? 'connector_call') as SandboxSideEffectDTO['kind'],
        label: r.label.replace(/^Simulation:\s*/, ''), detail: String((r.output as { summary?: unknown } | null)?.summary ?? '') || null, planStepId: r.planStepId,
      }));
    }
    return { runId: run.id, status: ai().overallGuardrailStatus(evaluations), evaluations, sandbox, sideEffects };
  }

  /** Run history: pass / warn / fail per run (runs of this workspace only; unknown ids are left out). */
  @Get('run-summaries')
  async summaries(@Auth() auth: AuthContext, @Query('ids') ids?: string): Promise<RunGuardrailSummaryDTO[]> {
    const list = [...new Set((ids ?? '').split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 200);
    for (const id of list) assertUuid(id, 'Run');
    if (!list.length) return [];
    const db = getDb();
    const runs = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.workspaceId, auth.workspace.id), inArray(agentRuns.id, list)));
    const allowed = runs.map((r) => r.id);
    if (!allowed.length) return [];
    const checks = await db.select({ runId: guardrailChecks.runId, planStepId: guardrailChecks.planStepId, status: guardrailChecks.status, attempt: guardrailChecks.attempt, results: guardrailChecks.results })
      .from(guardrailChecks).where(inArray(guardrailChecks.runId, allowed)).orderBy(asc(guardrailChecks.createdAt));
    const byRun = new Map<string, typeof checks>();
    for (const c of checks) byRun.set(c.runId, [...(byRun.get(c.runId) ?? []), c]);
    const out: RunGuardrailSummaryDTO[] = [];
    for (const [runId, cs] of byRun) {
      const status = ai().overallGuardrailStatus(cs);
      if (status === 'none') continue;
      // Count the latest evaluation of each step.
      const latest = new Map<string, (typeof cs)[number]>();
      for (const c of cs) latest.set(c.planStepId ?? 'final', c);
      const results = [...latest.values()].flatMap((c) => c.results);
      out.push({
        runId, status,
        passed: results.filter((r) => r.status === 'pass').length,
        warned: results.filter((r) => r.status === 'fail' && r.policy !== 'block').length,
        failed: results.filter((r) => r.status === 'fail' && r.policy === 'block').length,
      });
    }
    return out;
  }

  // ───────────── per agent / workflow ─────────────

  private targetType(kind: string): TargetType {
    if (kind === 'agents') return 'custom_agent';
    if (kind === 'workflows') return 'workflow';
    throw new BadRequestException('Unknown target');
  }

  @Get(':kind/:id')
  async get(@Auth() auth: AuthContext, @Param('kind') kind: string, @Param('id') id: string): Promise<GuardrailPolicyDTO> {
    const t = await this.targets.load(auth, this.targetType(kind), id, 'view');
    return this.dto(auth, t.type, t.id, t.canEdit);
  }

  @Put(':kind/:id')
  async put(
    @Auth() auth: AuthContext, @Param('kind') kind: string, @Param('id') id: string,
    @ZBody(GuardrailConfigSchema) body: z.infer<typeof GuardrailConfigSchema>,
  ): Promise<GuardrailPolicyDTO> {
    const t = await this.targets.load(auth, this.targetType(kind), id, 'edit');
    await this.save(auth, t.type, t.id, body, t.name);
    return this.dto(auth, t.type, t.id, true);
  }
}
