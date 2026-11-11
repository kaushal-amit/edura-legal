import {
  BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Post, Put, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { and, eq, getDb, noticeDismissals, workspaceExperience } from '@edura/db';
import {
  LOGO_MAX_BYTES, LOGO_TYPES, UpdateBrandingSchema, UpdateNoticeSchema,
  type BrandingDTO, type NoticeDTO,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { iso } from '../common/mappers.js';
import { UploadSingle } from '../common/uploads.js';
import { AllowViewer, Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type ExperienceRow = typeof workspaceExperience.$inferSelect;

/** Magic-number check so a renamed file cannot be stored as a logo (SVG is refused: it can carry script). */
export function sniffImageType(buf: Buffer): (typeof LOGO_TYPES)[number] | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** G2 branding and G3 notice banner. Members read; admins write. */
@Controller()
export class ExperienceController {
  constructor(private readonly audit: AuditService) {}

  private async row(workspaceId: string): Promise<ExperienceRow | null> {
    const [r] = await getDb().select().from(workspaceExperience).where(eq(workspaceExperience.workspaceId, workspaceId)).limit(1);
    return r ?? null;
  }

  private brandingDto(r: ExperienceRow | null): BrandingDTO {
    const hasLogo = !!r && r.logoVersion > 0 && !!r.logoType;
    return {
      displayName: r?.displayName ?? '', accentColor: r?.accentColor ?? '', loginMessage: r?.loginMessage ?? '',
      hasLogo, logoUrl: hasLogo ? `/api/branding/logo?v=${r!.logoVersion}` : null,
    };
  }

  private async upsert(workspaceId: string, set: Partial<typeof workspaceExperience.$inferInsert>): Promise<ExperienceRow> {
    const [r] = await getDb().insert(workspaceExperience).values({ workspaceId, ...set })
      .onConflictDoUpdate({ target: workspaceExperience.workspaceId, set: { ...set, updatedAt: new Date() } }).returning();
    return r!;
  }

  // ───────── branding ─────────

  @Get('branding')
  async branding(@Auth() auth: AuthContext): Promise<BrandingDTO> {
    return this.brandingDto(await this.row(auth.workspace.id));
  }

  @Put('admin/branding')
  @Roles('owner', 'admin')
  async updateBranding(@Auth() auth: AuthContext, @ZBody(UpdateBrandingSchema) body: z.infer<typeof UpdateBrandingSchema>): Promise<BrandingDTO> {
    const set: Partial<typeof workspaceExperience.$inferInsert> = {};
    if (body.displayName !== undefined) set.displayName = body.displayName;
    if (body.accentColor !== undefined) set.accentColor = body.accentColor.toLowerCase();
    if (body.loginMessage !== undefined) set.loginMessage = body.loginMessage;
    const r = await this.upsert(auth.workspace.id, set);
    await this.audit.log(auth, 'branding.update', { type: 'workspace', id: auth.workspace.id }, { fields: Object.keys(set) });
    return this.brandingDto(r);
  }

  /** multipart field `file`: PNG, JPEG or WebP up to 256 KB. */
  @Post('admin/branding/logo')
  @Roles('owner', 'admin')
  @HttpCode(200)
  @UseInterceptors(UploadSingle(LOGO_MAX_BYTES))
  async uploadLogo(@Auth() auth: AuthContext, @UploadedFile() file?: Express.Multer.File): Promise<BrandingDTO> {
    if (!file) throw new BadRequestException("No file uploaded (multipart field 'file')");
    const type = sniffImageType(file.buffer);
    if (!type) throw new BadRequestException('The logo must be a PNG, JPEG or WebP image');
    const prev = await this.row(auth.workspace.id);
    const r = await this.upsert(auth.workspace.id, { logo: file.buffer, logoType: type, logoVersion: (prev?.logoVersion ?? 0) + 1 });
    await this.audit.log(auth, 'branding.update', { type: 'workspace', id: auth.workspace.id }, { fields: ['logo'], bytes: file.size });
    return this.brandingDto(r);
  }

  @Delete('admin/branding/logo')
  @Roles('owner', 'admin')
  async removeLogo(@Auth() auth: AuthContext): Promise<BrandingDTO> {
    const prev = await this.row(auth.workspace.id);
    if (!prev) return this.brandingDto(null);
    const r = await this.upsert(auth.workspace.id, { logo: null, logoType: null, logoVersion: 0 });
    await this.audit.log(auth, 'branding.update', { type: 'workspace', id: auth.workspace.id }, { fields: ['logo'], removed: true });
    return this.brandingDto(r);
  }

  @Get('branding/logo')
  async logo(@Auth() auth: AuthContext, @Res() res: Response): Promise<void> {
    const r = await this.row(auth.workspace.id);
    if (!r?.logo || !r.logoType) throw new NotFoundException('No logo');
    res.setHeader('Content-Type', r.logoType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.end(r.logo);
  }

  // ───────── notice ─────────

  private async noticeDto(workspaceId: string, userId: string, r: ExperienceRow | null, admin: boolean): Promise<NoticeDTO> {
    const active = !!r && r.noticeActive && r.noticeText.length > 0;
    let dismissed = false;
    if (active) {
      const [d] = await getDb().select({ v: noticeDismissals.noticeVersion }).from(noticeDismissals)
        .where(and(eq(noticeDismissals.workspaceId, workspaceId), eq(noticeDismissals.userId, userId), eq(noticeDismissals.noticeVersion, r!.noticeVersion))).limit(1);
      dismissed = !!d;
    }
    return {
      active, text: active || admin ? r?.noticeText ?? '' : '', level: r?.noticeLevel ?? 'info',
      version: r?.noticeVersion ?? 0, dismissed, updatedAt: r ? iso(r.updatedAt) : null,
    };
  }

  /** The banner for the caller. Members only receive the text while it is active. */
  @Get('notice')
  async notice(@Auth() auth: AuthContext): Promise<NoticeDTO> {
    return this.noticeDto(auth.workspace.id, auth.user.id, await this.row(auth.workspace.id), false);
  }

  @Get('admin/notice')
  @Roles('owner', 'admin')
  async adminNotice(@Auth() auth: AuthContext): Promise<NoticeDTO> {
    return this.noticeDto(auth.workspace.id, auth.user.id, await this.row(auth.workspace.id), true);
  }

  @Put('admin/notice')
  @Roles('owner', 'admin')
  async updateNotice(@Auth() auth: AuthContext, @ZBody(UpdateNoticeSchema) body: z.infer<typeof UpdateNoticeSchema>): Promise<NoticeDTO> {
    if (body.active && !body.text) throw new BadRequestException('Write the notice text first');
    const prev = await this.row(auth.workspace.id);
    const textChanged = (prev?.noticeText ?? '') !== body.text || (prev?.noticeLevel ?? 'info') !== body.level;
    const reactivated = !!prev && !prev.noticeActive && body.active;
    const bump = textChanged || reactivated ? 1 : 0;
    const r = await this.upsert(auth.workspace.id, {
      noticeText: body.text, noticeLevel: body.level, noticeActive: body.active,
      noticeVersion: (prev?.noticeVersion ?? 0) + bump,
    });
    await this.audit.log(auth, 'notice.update', { type: 'workspace', id: auth.workspace.id }, { active: body.active, level: body.level, version: r.noticeVersion });
    return this.noticeDto(auth.workspace.id, auth.user.id, r, true);
  }

  /** Dismisses the current notice version for the caller only. */
  @Post('notice/dismiss')
  @HttpCode(200)
  @AllowViewer()
  async dismiss(@Auth() auth: AuthContext): Promise<NoticeDTO> {
    const r = await this.row(auth.workspace.id);
    if (r && r.noticeActive) {
      await getDb().insert(noticeDismissals).values({ workspaceId: auth.workspace.id, userId: auth.user.id, noticeVersion: r.noticeVersion }).onConflictDoNothing();
    }
    return this.noticeDto(auth.workspace.id, auth.user.id, r, false);
  }
}
