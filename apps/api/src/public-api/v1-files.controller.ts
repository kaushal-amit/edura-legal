import { Body, Get, HttpCode, Param, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { PROJECT_FILES_PAGE_MAX, V1CreateProject, type FileDTO, type V1FileDTO, type V1FileTextDTO, type V1ProjectDTO } from '@edura/shared';
import type { z as z4 } from 'zod/v4';
import { Auth, type AuthContext } from '../common/types.js';
import { Scope } from './api-key.guard.js';
import { Internal, list, V1Controller, V1Uploads } from './v1.common.js';
import { v1File, v1FileText, v1Project } from './v1.mappers.js';
import { V1Body } from './v1.pipe.js';

@V1Controller('')
export class V1FilesController {
  constructor(private readonly internal: Internal) {}

  @Get('projects')
  @Scope('files:read')
  async listProjects(@Auth() auth: AuthContext): Promise<{ data: V1ProjectDTO[] }> {
    return list((await this.internal.projects.list(auth)).map(v1Project));
  }

  @Post('projects')
  @Scope('files:write')
  async createProject(@Auth() auth: AuthContext, @V1Body(V1CreateProject) body: z4.infer<typeof V1CreateProject>): Promise<V1ProjectDTO> {
    return v1Project(await this.internal.projects.create(auth, body));
  }

  @Get('projects/:id')
  @Scope('files:read')
  async getProject(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1ProjectDTO> {
    return v1Project(await this.internal.projects.get(auth, id));
  }

  @Get('projects/:id/files')
  @Scope('files:read')
  async listFiles(@Auth() auth: AuthContext, @Param('id') id: string, @Query('q') q?: string): Promise<{ data: V1FileDTO[] }> {
    // Phase 11 — J (F12): the internal list is paged; the public list returns up to the page maximum (1,000).
    const page = await this.internal.projects.listFiles(auth, id, undefined, typeof q === 'string' ? q : undefined, String(PROJECT_FILES_PAGE_MAX)) as FileDTO[];
    return list(page.map(v1File));
  }

  @Post('projects/:id/files')
  @HttpCode(201)
  @Scope('files:write')
  @UseInterceptors(V1Uploads())
  async upload(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @UploadedFiles() uploaded: Express.Multer.File[], @Body('folderId') folderId?: string,
  ): Promise<{ data: V1FileDTO[] }> {
    return list((await this.internal.projects.upload(auth, id, uploaded, folderId)).map(v1File));
  }

  @Get('files/:id')
  @Scope('files:read')
  async getFile(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1FileDTO> {
    return v1File(await this.internal.files.get(auth, id));
  }

  @Get('files/:id/text')
  @Scope('files:read')
  async getText(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1FileTextDTO> {
    return v1FileText(await this.internal.files.text(auth, id));
  }
}
