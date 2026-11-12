// Phase 8 — M: cost roll-ups by matter and by profile attribute, plus the "features not enabled yet" recommendations.
import { Injectable } from '@nestjs/common';
import {
  and, apiKeys, channelInboxes, clientMatters, connectors, customAgents, desc, eq, featureSettings, getDb, gte, inArray, matters, playbooks,
  slackInstallations, sql, ssoConfigs, usageEvents, usageLimits, userProfileAttrs, watchProfiles,
} from '@edura/db';
import {
  FEATURE_DEFINITIONS, FEATURE_KEYS, type CostBreakdownDTO, type CostBreakdownDimension, type FeatureRecommendationDTO,
  type MatterCostReportDTO, type MatterCostRowDTO,
} from '@edura/shared';
import { emailTransportStatus, usageCostSql } from '@edura/ai';

const clampDays = (d: number | undefined, def = 30): number => Math.min(365, Math.max(1, Math.floor(d && Number.isFinite(d) ? d : def)));

@Injectable()
export class CostService {
  /** Usage by matter (and client-matter), including the share with no matter context. */
  async byMatter(workspaceId: string, daysRaw?: number): Promise<MatterCostReportDTO> {
    const days = clampDays(daysRaw);
    const since = new Date(Date.now() - days * 86_400_000);
    const db = getDb();
    const cost = usageCostSql();
    const scope = and(eq(usageEvents.workspaceId, workspaceId), gte(usageEvents.createdAt, since));
    const rows = await db.select({
      matterId: usageEvents.matterId, clientMatterId: usageEvents.clientMatterId,
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)::float8`,
      cost,
    }).from(usageEvents).where(scope).groupBy(usageEvents.matterId, usageEvents.clientMatterId).orderBy(desc(cost)).limit(500);

    const mIds = [...new Set(rows.map((r) => r.matterId).filter((x): x is string => !!x))];
    const cIds = [...new Set(rows.map((r) => r.clientMatterId).filter((x): x is string => !!x))];
    const mNames = new Map<string, string>();
    const cNames = new Map<string, string>();
    if (mIds.length) {
      const ms = await db.select({ id: matters.id, name: matters.name, number: matters.matterNumber }).from(matters)
        .where(and(eq(matters.workspaceId, workspaceId), inArray(matters.id, mIds)));
      for (const m of ms) mNames.set(m.id, m.number ? `${m.name} (${m.number})` : m.name);
    }
    if (cIds.length) {
      const cs = await db.select({ id: clientMatters.id, client: clientMatters.clientNumber, number: clientMatters.matterNumber, name: clientMatters.matterName }).from(clientMatters)
        .where(and(eq(clientMatters.workspaceId, workspaceId), inArray(clientMatters.id, cIds)));
      for (const c of cs) cNames.set(c.id, `${c.client}-${c.number}${c.name ? ` ${c.name}` : ''}`);
    }

    const label = (matterId: string | null, clientMatterId: string | null): string =>
      (matterId && mNames.get(matterId)) || (clientMatterId && cNames.get(clientMatterId)) || (matterId || clientMatterId ? 'Deleted matter' : 'No matter');
    const toRow = (r: (typeof rows)[number]): MatterCostRowDTO => ({
      matterId: r.matterId, clientMatterId: r.clientMatterId, label: label(r.matterId, r.clientMatterId),
      calls: Number(r.calls), inputTokens: Number(r.inputTokens), outputTokens: Number(r.outputTokens), costUsd: Number(r.cost),
    });
    const out = rows.map(toRow);
    const byCm = new Map<string, MatterCostRowDTO>();
    for (const r of out) {
      if (!r.clientMatterId) continue;
      const cur = byCm.get(r.clientMatterId) ?? { matterId: null, clientMatterId: r.clientMatterId, label: cNames.get(r.clientMatterId) ?? 'Deleted client matter', calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
      cur.calls += r.calls; cur.inputTokens += r.inputTokens; cur.outputTokens += r.outputTokens; cur.costUsd += r.costUsd;
      byCm.set(r.clientMatterId, cur);
    }
    const attributed = out.filter((r) => r.matterId || r.clientMatterId).reduce((s, r) => s + r.costUsd, 0);
    const unattributed = out.filter((r) => !r.matterId && !r.clientMatterId).reduce((s, r) => s + r.costUsd, 0);
    return {
      days, rows: out, attributedCostUsd: attributed, unattributedCostUsd: unattributed,
      byClientMatter: [...byCm.values()].sort((a, b) => b.costUsd - a.costUsd),
    };
  }

  /** Usage by a SCIM profile attribute (job title, practice area, department). Members without the attribute are grouped as "(not set)". */
  async breakdown(workspaceId: string, dimension: CostBreakdownDimension, daysRaw?: number): Promise<CostBreakdownDTO> {
    const days = clampDays(daysRaw);
    const since = new Date(Date.now() - days * 86_400_000);
    const col = dimension === 'jobTitle' ? userProfileAttrs.jobTitle : dimension === 'practiceArea' ? userProfileAttrs.practiceArea : userProfileAttrs.department;
    const key = sql<string>`coalesce(nullif(${col}, ''), '(not set)')`;
    const cost = usageCostSql();
    const rows = await getDb().select({
      key, users: sql<number>`count(distinct ${usageEvents.userId})::int`, calls: sql<number>`count(*)::int`,
      tokens: sql<number>`coalesce(sum(${usageEvents.inputTokens} + ${usageEvents.outputTokens}), 0)::float8`, cost,
    }).from(usageEvents)
      .leftJoin(userProfileAttrs, and(eq(userProfileAttrs.workspaceId, usageEvents.workspaceId), eq(userProfileAttrs.userId, usageEvents.userId)))
      .where(and(eq(usageEvents.workspaceId, workspaceId), gte(usageEvents.createdAt, since)))
      .groupBy(key).orderBy(desc(cost)).limit(100);
    return { days, dimension, rows: rows.map((r) => ({ key: r.key, users: Number(r.users), calls: Number(r.calls), tokens: Number(r.tokens), costUsd: Number(r.cost) })) };
  }

  /** Features and setup steps the workspace has not turned on yet, for the admin panel. */
  async recommendations(workspaceId: string): Promise<FeatureRecommendationDTO[]> {
    const db = getDb();
    const n = sql<number>`count(*)::int`;
    const count = async (q: Promise<{ n: number }[]>): Promise<number> => Number((await q)[0]?.n ?? 0);
    const [sso, keys, slack, limits, pbs, agents, watch, conns, inboxes, offRows] = await Promise.all([
      count(db.select({ n }).from(ssoConfigs).where(eq(ssoConfigs.workspaceId, workspaceId))),
      count(db.select({ n }).from(apiKeys).where(eq(apiKeys.workspaceId, workspaceId))),
      count(db.select({ n }).from(slackInstallations).where(eq(slackInstallations.workspaceId, workspaceId))),
      count(db.select({ n }).from(usageLimits).where(eq(usageLimits.workspaceId, workspaceId))),
      count(db.select({ n }).from(playbooks).where(eq(playbooks.workspaceId, workspaceId))),
      count(db.select({ n }).from(customAgents).where(eq(customAgents.workspaceId, workspaceId))),
      count(db.select({ n }).from(watchProfiles).where(eq(watchProfiles.workspaceId, workspaceId))),
      count(db.select({ n }).from(connectors).where(eq(connectors.workspaceId, workspaceId))),
      count(db.select({ n }).from(channelInboxes).where(eq(channelInboxes.workspaceId, workspaceId))),
      db.select().from(featureSettings).where(eq(featureSettings.workspaceId, workspaceId)),
    ]);
    const out: FeatureRecommendationDTO[] = [];
    const add = (key: string, label: string, description: string, reason: string, settingsPath: string) => out.push({ key, label, description, reason, settingsPath });

    const explicit = new Map(offRows.map((r) => [r.key, r.enabled]));
    for (const k of FEATURE_KEYS) {
      const def = FEATURE_DEFINITIONS[k];
      const enabled = explicit.has(k) ? explicit.get(k)! : def.defaultEnabled;
      if (!enabled) add(`feature:${k}`, def.label, def.description, 'Switched off for this workspace.', '/settings');
    }
    if (emailTransportStatus().banner) add('email', 'Email delivery', 'Task, review, sharing, intake and export emails.', 'Email is only being logged, not sent.', '/settings');
    if (!sso) add('sso', 'Single sign-on', 'SAML or OIDC sign-in with automatic provisioning.', 'No identity provider is connected.', '/settings');
    if (!pbs) add('playbooks', 'Playbooks', 'Review contracts against your own positions.', 'No playbook has been created.', '/contracts');
    if (!agents) add('custom_agents', 'Custom agents', 'Reusable agents for recurring work.', 'No custom agent has been built.', '/agents');
    if (!watch) add('watch', 'Horizon scanning', 'Track regulatory change that matters to you.', 'No watch profile exists.', '/watch');
    if (!conns) add('connectors', 'Connectors', 'Bring your own tools and data into Assist and agents.', 'No connector is configured.', '/settings');
    if (!slack && !inboxes) add('channels', 'Slack and email channels', 'Intake and Q&A where people already work.', 'No channel is connected.', '/settings');
    if (!keys) add('api', 'API keys', 'Connect Edura Legal to your own systems.', 'No API key has been created.', '/settings');
    if (!limits) add('limits', 'Usage limits', 'Cap spend per day or month, by user, group or feature.', 'No usage limit is set.', '/settings');
    return out;
  }
}
