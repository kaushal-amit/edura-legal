import { Body, Get, HttpCode, Param, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import type { z as z4 } from 'zod/v4';
import {
  V1CreateGrid, V1RunReview, type V1ContractDTO, type V1ContractFindingDTO, type V1ContractSummaryDTO, type V1GridDTO, type V1GridSummaryDTO,
} from '@edura/shared';
import { Auth, type AuthContext } from '../common/types.js';
import { Scope } from './api-key.guard.js';
import { Internal, list, V1Controller, V1Uploads } from './v1.common.js';
import { v1Contract, v1ContractSummary, v1Finding, v1Grid, v1GridSummary } from './v1.mappers.js';
import { V1Body } from './v1.pipe.js';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

@V1Controller('')
export class V1GridsController {
  constructor(private readonly internal: Internal) {}

  @Get('projects/:id/grids')
  @Scope('grids')
  async listGrids(@Auth() auth: AuthContext, @Param('id') projectId: string): Promise<{ data: V1GridSummaryDTO[] }> {
    return list((await this.internal.grids.listForProject(auth, projectId)).map(v1GridSummary));
  }

  @Post('grids')
  @HttpCode(201)
  @Scope('grids')
  async createGrid(@Auth() auth: AuthContext, @V1Body(V1CreateGrid) body: z4.infer<typeof V1CreateGrid>): Promise<V1GridDTO> {
    return v1Grid(await this.internal.grids.create(auth, body));
  }

  @Get('grids/:id')
  @Scope('grids')
  async getGrid(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1GridDTO> {
    return v1Grid(await this.internal.grids.get(auth, id));
  }
}

@V1Controller('contracts')
export class V1ContractsController {
  constructor(private readonly internal: Internal) {}

  @Get()
  @Scope('contracts')
  async list(
    @Auth() auth: AuthContext, @Query('status') status?: string, @Query('projectId') projectId?: string, @Query('matterId') matterId?: string,
  ): Promise<{ data: V1ContractSummaryDTO[] }> {
    const rows = await this.internal.contracts.list(auth, str(status), undefined, str(matterId), str(projectId), undefined);
    return list(rows.map(v1ContractSummary));
  }

  /** multipart: `files` (one contract) + optional title, playbookId, projectId, matterId, autoReview. */
  @Post()
  @HttpCode(201)
  @Scope('contracts')
  @UseInterceptors(V1Uploads(2))
  async create(@Auth() auth: AuthContext, @UploadedFiles() uploaded: Express.Multer.File[] | undefined, @Body() body: Record<string, unknown>): Promise<V1ContractDTO> {
    return v1Contract(await this.internal.contracts.create(auth, uploaded, body ?? {}));
  }

  @Get(':id')
  @Scope('contracts')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1ContractDTO> {
    return v1Contract(await this.internal.contracts.get(auth, id));
  }

  @Post(':id/review')
  @HttpCode(202)
  @Scope('contracts')
  async review(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1RunReview) body: z4.infer<typeof V1RunReview>): Promise<{ pending: number }> {
    return this.internal.contracts.review(auth, id, body);
  }

  @Get(':id/findings')
  @Scope('contracts')
  async findings(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ data: V1ContractFindingDTO[] }> {
    const c = await this.internal.contracts.get(auth, id);
    return list(c.findings.filter((f) => !c.currentVersionId || !f.versionId || f.versionId === c.currentVersionId).map(v1Finding));
  }
}
