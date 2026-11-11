// Phase 5 — Enterprise hardening (agent S): DTO mapping and the security dashboard queries.
import { Injectable } from '@nestjs/common';
import {
  and, auditEvents, count, desc, dlpPolicies, eq, getDb, gte, inArray, isNull, memberships, scimTokens, siemDestinations, sql, ssoConfigs,
  usageEvents, usageLimits, users,
} from '@edura/db';
import {
  SECURITY_EVENT_CATEGORIES, type AuditAction, type SecurityDashboardDTO, type SecurityEventCategory, type SecurityEventDTO, type SecurityRegion,
  type SecurityStatusItem, type SiemDestinationDTO, type UsageLimitDTO,
} from '@edura/shared';
import { ai } from '../common/lazy.js';
import type { AuthContext } from '../common/types.js';

type SiemRow = typeof siemDestinations.$inferSelect;
type LimitRow = typeof usageLimits.$inferSelect;

/** Audit actions per dashboard category. Failed logins are `auth.login` rows with metadata.outcome = 'failure'. */
export const CATEGORY_ACTIONS: Record<Exclude<SecurityEventCategory, 'failed_login'>, string[]> = {
  permission: [
    'admin.member_invite', 'admin.member_role', 'admin.member_remove', 'group.create', 'group.update', 'group.delete',
    'wall.create', 'wall.update', 'wall.delete', 'space.member_add', 'space.member_remove', 'scim.token', 'scim.provision',
  ],
  share: ['thread.share', 'project.share', 'agent_builder.share', 'space.resource_approve', 'space.resource_request'],
  addin: ['addin.pair', 'addin.revoke'],
  dlp: ['security.dlp_hit'],
  limit: ['security.limit_hit'],
  key: ['security.key_configure', 'security.key_rotate', 'security.key_revoke'],
  config: ['security.region_update', 'security.dlp_update', 'security.siem_configure', 'security.siem_test', 'security.limit_update', 'sso.configure', 'admin.settings'],
};
const ACTION_CATEGORY = new Map<string, SecurityEventCategory>(
  Object.entries(CATEGORY_ACTIONS).flatMap(([c, actions]) => actions.map((a) => [a, c as SecurityEventCategory] as const)),
);
const ALL_ACTIONS = [...ACTION_CATEGORY.keys()] as AuditAction[];
const failedLogin = sql`(${auditEvents.action} = 'auth.login' and ${auditEvents.metadata} ->> 'outcome' = 'failure')`;

export const COMMON_FEATURES = ['assist', 'grid', 'agent', 'workflow', 'research', 'contract', 'chronology', 'matter', 'watch', 'insights', 'intake', 'verify', 'summary', 'title'];

@Injectable()
export class SecurityService {
  siemDTO(row: SiemRow, pending: number): SiemDestinationDTO {
    const m = (row.metadata ?? {}) as Record<string, unknown>;
    return {
      id: row.id, kind: row.kind, name: row.name, endpoint: row.endpoint,
      options: Object.fromEntries(Object.entries(ai().siemOptions(row)).filter(([, v]) => typeof v === 'string' && v)) as Record<string, string>,
      enabled: row.enabled, status: row.status, lastError: row.lastError, lastShippedAt: row.lastShippedAt?.toISOString() ?? null,
      shipped: Number(m.shipped ?? 0), failures: Number(m.failures ?? 0),
      nextAttemptAt: typeof m.nextAttemptAt === 'string' ? m.nextAttemptAt : null,
      pending, createdAt: row.createdAt.toISOString(),
    };
  }

  async limitDTO(row: LimitRow, names: Map<string, string>): Promise<UsageLimitDTO> {
    const { start, resetAt } = ai().periodBounds(row.period);
    const u = await ai().usageSince(row.workspaceId, row.scope, row.subject, start);
    const ratio = ai().limitRatio(row, u);
    return {
      id: row.id, scope: row.scope, subject: row.subject,
      subjectLabel: row.scope === 'user' ? (names.get(row.subject ?? '') ?? 'Former member') : row.subject,
      period: row.period, maxTokens: row.maxTokens, maxCostUsd: row.maxCostUsd == null ? null : Number(row.maxCostUsd),
      action: row.action, enabled: row.enabled,
      usage: { tokens: u.tokens, costUsd: Math.round(u.costUsd * 10_000) / 10_000, periodStart: start.toISOString(), resetAt: resetAt.toISOString() },
      ratio: Math.round(ratio * 1000) / 1000, exceeded: ratio >= 1,
    };
  }

  async memberNames(workspaceId: string): Promise<{ id: string; name: string; email: string }[]> {
    return getDb().select({ id: users.id, name: users.name, email: users.email }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.workspaceId, workspaceId)).orderBy(users.name);
  }

  async knownFeatures(workspaceId: string): Promise<string[]> {
    const rows = await getDb().selectDistinct({ f: usageEvents.feature }).from(usageEvents).where(eq(usageEvents.workspaceId, workspaceId)).limit(100);
    return [...new Set([...COMMON_FEATURES, ...rows.map((r) => r.f)])].sort();
  }

  // ───────────── events ─────────────

  async events(workspaceId: string, days: number, category: SecurityEventCategory | undefined, limit: number): Promise<SecurityEventDTO[]> {
    const since = new Date(Date.now() - days * 86_400_000);
    const which = category === 'failed_login' ? failedLogin
      : category ? inArray(auditEvents.action, CATEGORY_ACTIONS[category] as AuditAction[])
        : sql`(${inArray(auditEvents.action, ALL_ACTIONS)} or ${failedLogin})`;
    const rows = await getDb().select({ e: auditEvents, name: users.name }).from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(eq(auditEvents.workspaceId, workspaceId), gte(auditEvents.createdAt, since), which))
      .orderBy(desc(auditEvents.createdAt)).limit(limit);
    return rows.map(({ e, name }) => ({
      id: e.id, action: e.action,
      category: e.action === 'auth.login' ? 'failed_login' : (ACTION_CATEGORY.get(e.action) ?? 'config'),
      userName: name ?? null, resourceType: e.resourceType, resourceId: e.resourceId, ip: e.ip,
      metadata: e.metadata ?? {}, createdAt: e.createdAt.toISOString(),
    }));
  }

  // ───────────── dashboard ─────────────

  async dashboard(auth: AuthContext): Promise<SecurityDashboardDTO> {
    const ws = auth.workspace.id;
    const db = getDb();
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [sso] = await db.select().from(ssoConfigs).where(eq(ssoConfigs.workspaceId, ws)).limit(1);
    const [scim] = await db.select({ n: count() }).from(scimTokens).where(and(eq(scimTokens.workspaceId, ws), isNull(scimTokens.revokedAt)));
    const key = await ai().getKeyStatus(ws);
    const [dlpRow] = await db.select().from(dlpPolicies).where(eq(dlpPolicies.workspaceId, ws)).limit(1);
    const dlp = ai().dlpPolicyDTO(dlpRow);
    const siem = await db.select().from(siemDestinations).where(eq(siemDestinations.workspaceId, ws));
    const limits = await db.select().from(usageLimits).where(eq(usageLimits.workspaceId, ws));
    const names = new Map((await this.memberNames(ws)).map((m) => [m.id, m.name]));
    const limitDTOs = await Promise.all(limits.filter((l) => l.enabled).map((l) => this.limitDTO(l, names)));
    const region = (auth.workspace.region || 'us') as SecurityRegion;
    const loc = ai().regionLocation(region);
    const ipList = auth.workspace.settings?.ipAllowlist ?? [];

    const status: SecurityStatusItem[] = [
      {
        id: 'sso', label: 'Single sign-on',
        value: sso?.enabled ? (sso.enforced ? 'Enforced' : 'Enabled') : 'Off',
        tone: sso?.enabled ? 'ok' : 'off', detail: sso?.enabled && sso.emailDomains.length ? sso.emailDomains.join(', ') : undefined,
      },
      { id: 'scim', label: 'SCIM provisioning', value: Number(scim?.n ?? 0) > 0 ? `${scim!.n} active token${Number(scim!.n) === 1 ? '' : 's'}` : 'Off', tone: Number(scim?.n ?? 0) > 0 ? 'ok' : 'off' },
      { id: 'ip', label: 'IP allow-list', value: ipList.length ? `${ipList.length} range${ipList.length === 1 ? '' : 's'}` : 'Any address', tone: ipList.length ? 'ok' : 'off' },
      {
        id: 'keys', label: 'Encryption keys',
        value: key.provider === 'local' ? 'Platform-managed' : `${key.provider === 'aws_kms' ? 'AWS KMS' : 'Vault Transit'} · ${key.status}`,
        tone: key.provider === 'local' ? 'off' : key.status === 'active' ? 'ok' : 'error', detail: key.error ?? undefined,
      },
      {
        id: 'region', label: 'Data region', value: region.toUpperCase(),
        tone: loc.storageRegional && loc.modelRegional ? 'ok' : 'warn',
        detail: `${loc.storageRegional ? 'Files in' : 'Files in default location'} ${loc.storageLocation}; model ${loc.modelEndpoint}`,
      },
      { id: 'dlp', label: 'Data-loss prevention', value: dlp.mode === 'off' ? 'Off' : dlp.mode[0]!.toUpperCase() + dlp.mode.slice(1), tone: dlp.mode === 'off' ? 'off' : 'ok' },
      {
        id: 'siem', label: 'SIEM export',
        value: siem.length ? `${siem.filter((s) => s.enabled).length} destination${siem.length === 1 ? '' : 's'}` : 'Off',
        tone: !siem.length ? 'off' : siem.some((s) => s.enabled && s.status === 'error') ? 'error' : 'ok',
        detail: siem.find((s) => s.status === 'error')?.lastError ?? undefined,
      },
      {
        id: 'limits', label: 'Usage limits',
        value: limitDTOs.length ? `${limitDTOs.length} active${limitDTOs.some((l) => l.exceeded) ? ` · ${limitDTOs.filter((l) => l.exceeded).length} reached` : ''}` : 'None',
        tone: !limitDTOs.length ? 'off' : limitDTOs.some((l) => l.exceeded) ? 'warn' : 'ok',
      },
    ];

    // Counts by category over 30 days.
    const rows = await db.select({ action: auditEvents.action, n: count() }).from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, ws), gte(auditEvents.createdAt, since), inArray(auditEvents.action, ALL_ACTIONS)))
      .groupBy(auditEvents.action);
    const counts = Object.fromEntries(SECURITY_EVENT_CATEGORIES.map((c) => [c, 0])) as Record<SecurityEventCategory, number | null>;
    for (const r of rows) {
      const c = ACTION_CATEGORY.get(r.action);
      if (c) counts[c] = (counts[c] ?? 0) + Number(r.n);
    }
    // Failed logins are only known once the auth module records them (auth.login with metadata.outcome = 'failure').
    const [failed] = await db.select({ n: count() }).from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, ws), gte(auditEvents.createdAt, since), failedLogin));
    counts.failed_login = Number(failed?.n ?? 0);
    if (!counts.failed_login) {
      const [any] = await db.select({ id: auditEvents.id }).from(auditEvents).where(failedLogin).limit(1);
      if (!any) counts.failed_login = null;
    }

    const dayRows = await db.select({
      day: sql<string>`to_char(${auditEvents.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`, n: count(),
      dlp: sql<string>`count(*) filter (where ${auditEvents.action} = 'security.dlp_hit')`,
    }).from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, ws), gte(auditEvents.createdAt, since), sql`(${inArray(auditEvents.action, ALL_ACTIONS)} or ${failedLogin})`))
      .groupBy(sql`1`);
    const byDay = new Map(dayRows.map((r) => [r.day, r]));
    const daily: SecurityDashboardDTO['daily'] = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      const r = byDay.get(d);
      daily.push({ day: d, total: Number(r?.n ?? 0), dlp: Number(r?.dlp ?? 0) });
    }

    return { status, counts, daily, recent: await this.events(ws, 30, undefined, 25) };
  }
}
