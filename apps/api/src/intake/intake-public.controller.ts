// Phase 3 — Intake: public portal (no session). Business users without a seat submit and follow requests by a private link.
// Every route here is @Public(): zod-validated, size-capped, rate-limited per IP, and never reveals internal data.
import {
  BadRequestException, Body, Controller, Get, HttpCode, Logger, NotFoundException, Param, Post, Req, UploadedFiles, UseGuards,
  UseInterceptors, ConflictException, type CanActivate, type ExecutionContext, Injectable,
} from '@nestjs/common';
import { DiskUploads } from '../common/uploads.js';
import type { Request } from 'express';
import { and, eq, getDb, intakeRequestTypes, intakeRequests } from '@edura/db';
import {
  INTAKE_PUBLIC_MAX_FILES, INTAKE_PUBLIC_MAX_FILE_BYTES, PublicIntakeReplySchema, PublicIntakeSubmitSchema,
  type PublicIntakePortalDTO, type PublicIntakeRequestDTO, type PublicIntakeSubmitResultDTO,
} from '@edura/shared';
import { clientIp, Public } from '../common/types.js';
import {
  READ_LIMIT_PER_MINUTE, REPLY_LIMIT_PER_HOUR, SUBMIT_LIMIT_PER_HOUR, adminUserId, answersFor, assertUploadsAllowed,
  auditAnonymous, findEnabledPortal, announceNewRequest, insertRequest, newStatusToken, notifyUsers, parseJsonField, parseOrThrow, postMessage,
  publicRequestDTO, publicTypes, publishIntake, queueIntake, rateLimit, requestByToken, saveIntakeFiles, sha256, CLOSED_STATUSES,
  emailStatusLink,
} from './intake.service.js';
import { webOrigin } from '../sso/identity.js';

const logger = new Logger('IntakePublic');

/**
 * Rate-limits submissions before the upload is read. Guards run before interceptors, so a client over the
 * limit is refused before multer buffers up to 5 × 25 MB into memory.
 */
@Injectable()
class SubmitRateGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    await rateLimit('submit', clientIp(ctx.switchToHttp().getRequest<Request>()), SUBMIT_LIMIT_PER_HOUR, 3600);
    return true;
  }
}

const PUBLIC_UPLOAD = () => DiskUploads('files', INTAKE_PUBLIC_MAX_FILES, INTAKE_PUBLIC_MAX_FILE_BYTES); // Phase 11 — S1 (F5): streamed to disk

@Controller('intake/public')
export class IntakePublicController {
  /** The public form: the portal title, intro, and the request types a requester may pick. */
  @Get(':slug')
  @Public()
  async portal(@Req() req: Request, @Param('slug') slug: string): Promise<PublicIntakePortalDTO> {
    await rateLimit('read', clientIp(req), READ_LIMIT_PER_MINUTE, 60);
    const portal = await findEnabledPortal(slug);
    if (!portal) throw new NotFoundException('This request portal is not available');
    const types = await getDb().select().from(intakeRequestTypes).where(eq(intakeRequestTypes.workspaceId, portal.workspaceId));
    return {
      slug: portal.slug,
      title: portal.title,
      intro: portal.intro,
      types: publicTypes(types),
      maxFiles: INTAKE_PUBLIC_MAX_FILES,
      maxFileBytes: INTAKE_PUBLIC_MAX_FILE_BYTES,
    };
  }

  /** Submit a request (multipart: requesterName, requesterEmail, typeId, title, description, answers as JSON, up to 5 files). */
  @Post(':slug/requests')
  @Public()
  @HttpCode(201)
  @UseGuards(SubmitRateGuard)
  @UseInterceptors(PUBLIC_UPLOAD())
  async submit(
    @Req() req: Request,
    @Param('slug') slug: string,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() body: Record<string, unknown>,
  ): Promise<PublicIntakeSubmitResultDTO> {
    const portal = await findEnabledPortal(slug);
    if (!portal) throw new NotFoundException('This request portal is not available');
    const files = assertUploadsAllowed(uploaded, INTAKE_PUBLIC_MAX_FILES);
    const input = parseOrThrow(PublicIntakeSubmitSchema, { ...body, answers: parseJsonField(body.answers, 'Answers') });

    const domain = input.requesterEmail.split('@')[1]?.toLowerCase() ?? '';
    const allowed = (portal.allowedDomains ?? []).map((d) => d.toLowerCase());
    if (allowed.length && !allowed.includes(domain)) {
      throw new BadRequestException('Requests from this email address cannot be accepted here. Ask your legal contact to submit it.');
    }

    const db = getDb();
    const [type] = await db.select().from(intakeRequestTypes)
      .where(and(eq(intakeRequestTypes.id, input.typeId), eq(intakeRequestTypes.workspaceId, portal.workspaceId))).limit(1);
    if (!type || !type.active || !type.public) throw new BadRequestException('This request type is not available');
    const { answers } = answersFor(type, input.answers);

    const token = newStatusToken();
    const row = await insertRequest({
      workspaceId: portal.workspaceId, typeId: type.id, title: input.title, description: input.description,
      answers, status: 'new', priority: 'normal', channel: 'portal',
      requesterUserId: null, requesterName: input.requesterName, requesterEmail: input.requesterEmail,
      accessTokenHash: sha256(token), metadata: input.neededBy ? { neededBy: input.neededBy } : {},
    });
    const uploaderId = await adminUserId(portal.workspaceId);
    await saveIntakeFiles({ workspaceId: portal.workspaceId, uploaderId, requestId: row.id, uploaded: files });
    try {
      await queueIntake(row.id, 'triage');
    } catch {
      logger.warn(`triage could not be queued for ${row.reference}; the team can re-run it`);
    }
    await auditAnonymous(portal.workspaceId, 'intake.submit', row.id, { reference: row.reference, channel: 'portal', typeId: type.id, files: files.length });
    await announceNewRequest(row);
    // Phase 13 — L1: the private link is also emailed, so a requester who closes the page can still get back.
    const emailed = await emailStatusLink({
      to: input.requesterEmail, name: input.requesterName, reference: row.reference, title: row.title, portalTitle: portal.title,
      url: `${webOrigin()}/portal/r/${encodeURIComponent(token)}`,
    });
    return { reference: row.reference, statusToken: token, emailed };
  }

  /** The requester's status page, reached through the private link (the token is shown once at submit). */
  @Get('requests/:token')
  @Public()
  async status(@Req() req: Request, @Param('token') token: string): Promise<PublicIntakeRequestDTO> {
    await rateLimit('read', clientIp(req), READ_LIMIT_PER_MINUTE, 60);
    const row = await requestByToken(token);
    if (!row) throw new NotFoundException('Request not found. Check the link you were given.');
    return publicRequestDTO(row);
  }

  /** A requester reply. A request waiting for details goes back to triage. */
  @Post('requests/:token/messages')
  @Public()
  @HttpCode(201)
  async reply(@Req() req: Request, @Param('token') token: string, @Body() raw: Record<string, unknown>): Promise<PublicIntakeRequestDTO> {
    await rateLimit('reply', clientIp(req), REPLY_LIMIT_PER_HOUR, 3600);
    const row = await requestByToken(token);
    if (!row) throw new NotFoundException('Request not found. Check the link you were given.');
    if (CLOSED_STATUSES.includes(row.status)) throw new ConflictException('This request is closed. Submit a new request if you need more help.');
    const body = parseOrThrow(PublicIntakeReplySchema, raw);
    await postMessage({
      requestId: row.id, authorUserId: null, authorName: row.requesterName, fromRequester: true, fromAgent: false, internal: false, body: body.body,
    });
    const reopen = row.status === 'waiting_on_requester';
    await getDb().update(intakeRequests).set({ updatedAt: new Date(), ...(reopen ? { status: 'triage' as const } : {}) })
      .where(eq(intakeRequests.id, row.id));
    if (reopen) {
      try { await queueIntake(row.id, 'triage'); } catch { logger.warn(`triage could not be queued for ${row.reference}`); }
    }
    await notifyUsers({
      workspaceId: row.workspaceId, userIds: [row.assigneeId, row.reviewerId], kind: 'intake.message',
      title: `${row.requesterName} replied on ${row.reference}`, body: body.body.slice(0, 200), link: `/intake/${row.id}`,
    });
    await auditAnonymous(row.workspaceId, 'intake.message', row.id, { fromRequester: true, reopened: reopen });
    await publishIntake(row.workspaceId, row.id, reopen ? 'triage' : row.status);
    return publicRequestDTO((await requestByToken(token))!);
  }
}
