// Phase 8 — M: email preferences and status, the cost roll-ups and recommendations (admin), SCIM profile attributes (admin).
import { BadRequestException, Controller, Get, HttpCode, OnModuleInit, Post, Put, Query } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { and, eq, getDb, userProfileAttrs, users, emailPreferences } from '@edura/db';
import {
  COST_BREAKDOWN_DIMENSIONS, EMAIL_TYPES, EMAIL_TYPE_INFO, UpdateEmailPreferencesSchema, type CostBreakdownDTO, type CostBreakdownDimension,
  type EmailPreferencesDTO, type EmailStatusDTO, type FeatureRecommendationsDTO, type MatterCostReportDTO, type UserProfileAttrsDTO,
} from '@edura/shared';
import { queueChannelsEmail, channelsWebOrigin, emailTransportStatus, warnIfEmailNotDelivering } from '@edura/ai';
import type { z } from 'zod';
import { AuditService } from '../common/audit.service.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { CostService } from './cost.service.js';

const daysOf = (v: string | undefined): number | undefined => {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException('days must be a number');
  return n;
};

@Controller('email')
export class EmailP8Controller implements OnModuleInit {
  private readonly logger = new Logger('Email');
  constructor(private readonly audit: AuditService) {}

  /** Startup warning when email will not leave the server. */
  onModuleInit(): void {
    warnIfEmailNotDelivering((m) => this.logger.warn(m));
  }

  private async prefs(auth: AuthContext): Promise<EmailPreferencesDTO> {
    const [row] = await getDb().select().from(emailPreferences)
      .where(and(eq(emailPreferences.workspaceId, auth.workspace.id), eq(emailPreferences.userId, auth.user.id))).limit(1);
    const types = row?.types ?? {};
    return {
      types: EMAIL_TYPES.map((t) => ({ type: t, ...EMAIL_TYPE_INFO[t], enabled: types[t] !== false })),
      digest: row?.digest ?? false,
      delivering: !emailTransportStatus().banner,
    };
  }

  @Get('preferences')
  preferences(@Auth() auth: AuthContext): Promise<EmailPreferencesDTO> {
    return this.prefs(auth);
  }

  @Put('preferences')
  async update(@Auth() auth: AuthContext, @ZBody(UpdateEmailPreferencesSchema) body: z.infer<typeof UpdateEmailPreferencesSchema>): Promise<EmailPreferencesDTO> {
    const db = getDb();
    const [row] = await db.select().from(emailPreferences)
      .where(and(eq(emailPreferences.workspaceId, auth.workspace.id), eq(emailPreferences.userId, auth.user.id))).limit(1);
    const types = { ...(row?.types ?? {}) };
    for (const [k, v] of Object.entries(body.types ?? {})) types[k] = v;
    const digest = body.digest ?? row?.digest ?? false;
    await db.insert(emailPreferences).values({ workspaceId: auth.workspace.id, userId: auth.user.id, types, digest })
      .onConflictDoUpdate({ target: [emailPreferences.workspaceId, emailPreferences.userId], set: { types, digest, updatedAt: new Date() } });
    await this.audit.log(auth, 'email.preferences_update', { type: 'user', id: auth.user.id }, { digest, changed: Object.keys(body.types ?? {}) });
    return this.prefs(auth);
  }

  /** Transport and banner state. Admins only (it names configuration). */
  @Get('status')
  @Roles('owner', 'admin')
  status(): EmailStatusDTO {
    return emailTransportStatus();
  }

  /** Sends a test message to the caller through the worker queue (title and link only). */
  @Post('test')
  @HttpCode(202)
  @Roles('owner', 'admin')
  async test(@Auth() auth: AuthContext): Promise<{ queued: true; transport: EmailStatusDTO['transport'] }> {
    await queueChannelsEmail({
      workspaceId: auth.workspace.id, to: auth.user.email, replyTo: null, subject: 'Edura Legal test email',
      body: `This is a test message from Edura Legal.\n\nOpen Edura Legal: ${channelsWebOrigin()}`,
      metadata: { kind: 'email.test', userId: auth.user.id },
    });
    await this.audit.log(auth, 'email.test_send', { type: 'user', id: auth.user.id }, { transport: emailTransportStatus().transport });
    return { queued: true, transport: emailTransportStatus().transport };
  }
}

@Controller('cost')
@Roles('owner', 'admin')
export class CostP8Controller {
  constructor(private readonly cost: CostService) {}

  @Get('matters')
  matters(@Auth() auth: AuthContext, @Query('days') days?: string): Promise<MatterCostReportDTO> {
    return this.cost.byMatter(auth.workspace.id, daysOf(days));
  }

  @Get('breakdown')
  breakdown(@Auth() auth: AuthContext, @Query('by') by?: string, @Query('days') days?: string): Promise<CostBreakdownDTO> {
    const dim = (by ?? 'practiceArea') as CostBreakdownDimension;
    if (!(COST_BREAKDOWN_DIMENSIONS as readonly string[]).includes(dim)) throw new BadRequestException(`by must be one of ${COST_BREAKDOWN_DIMENSIONS.join(', ')}`);
    return this.cost.breakdown(auth.workspace.id, dim, daysOf(days));
  }

  @Get('recommendations')
  async recommendations(@Auth() auth: AuthContext): Promise<FeatureRecommendationsDTO> {
    return { items: await this.cost.recommendations(auth.workspace.id) };
  }

  /** Profile attributes received from SCIM, for the admin to check. */
  @Get('profiles')
  async profiles(@Auth() auth: AuthContext): Promise<UserProfileAttrsDTO[]> {
    const rows = await getDb().select({ p: userProfileAttrs, email: users.email }).from(userProfileAttrs)
      .innerJoin(users, eq(users.id, userProfileAttrs.userId)).where(eq(userProfileAttrs.workspaceId, auth.workspace.id)).limit(1000);
    return rows.map((r) => ({ userId: r.p.userId, jobTitle: r.p.jobTitle, practiceArea: r.p.practiceArea, department: r.p.department, source: r.p.source }));
  }
}
