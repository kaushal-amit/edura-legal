import { BadRequestException, ConflictException, Get, HttpCode, Param, Post } from '@nestjs/common';
import type { z as z4 } from 'zod/v4';
import {
  ApproveResearchSchema, CreateResearchRunSchema, V1ApproveAgentRun, V1CreateAgentRun, V1CreateResearch,
  type V1AgentRunDTO, type V1ResearchRunDTO,
} from '@edura/shared';
import { Auth, type AuthContext } from '../common/types.js';
import { Scope } from './api-key.guard.js';
import { Internal, list, V1Controller } from './v1.common.js';
import { v1AgentRun, v1Research } from './v1.mappers.js';
import { V1Body } from './v1.pipe.js';

const EMPTY = { sources: [], projectIds: [], fileIds: [] };

@V1Controller('research/runs')
export class V1ResearchController {
  constructor(private readonly internal: Internal) {}

  @Get()
  @Scope('research')
  async list(@Auth() auth: AuthContext): Promise<{ data: V1ResearchRunDTO[] }> {
    return list((await this.internal.research.list(auth)).map(v1Research));
  }

  @Post()
  @HttpCode(201)
  @Scope('research')
  async create(@Auth() auth: AuthContext, @V1Body(V1CreateResearch) body: z4.infer<typeof V1CreateResearch>): Promise<V1ResearchRunDTO> {
    const parsed = CreateResearchRunSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.message).join('; '));
    return v1Research(await this.internal.research.create(auth, parsed.data));
  }

  @Get(':id')
  @Scope('research')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1ResearchRunDTO> {
    return v1Research(await this.internal.research.get(auth, id));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Scope('research')
  async approve(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1ResearchRunDTO> {
    return v1Research(await this.internal.research.approve(auth, id, ApproveResearchSchema.parse({})));
  }
}

@V1Controller('agents/runs')
export class V1AgentsController {
  constructor(private readonly internal: Internal) {}

  private async run(auth: AuthContext, id: string): Promise<V1AgentRunDTO> {
    return v1AgentRun(await this.internal.agents.get(auth, id));
  }

  @Get()
  @Scope('agents')
  async list(@Auth() auth: AuthContext): Promise<{ data: V1AgentRunDTO[] }> {
    return list((await this.internal.agents.list(auth)).map(v1AgentRun));
  }

  @Post()
  @HttpCode(201)
  @Scope('agents')
  async create(@Auth() auth: AuthContext, @V1Body(V1CreateAgentRun) body: z4.infer<typeof V1CreateAgentRun>): Promise<V1AgentRunDTO> {
    const { runId } = await this.internal.agents.start(auth, { task: body.task, context: body.context ?? EMPTY, ...(body.workflowId ? { workflowId: body.workflowId } : {}) });
    return this.run(auth, runId);
  }

  @Get(':id')
  @Scope('agents')
  get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1AgentRunDTO> {
    return this.run(auth, id);
  }

  @Post(':id/approve')
  @HttpCode(202)
  @Scope('agents')
  async approve(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1ApproveAgentRun) body: z4.infer<typeof V1ApproveAgentRun>): Promise<V1AgentRunDTO> {
    let steps = body.steps;
    if (!steps) {
      const current = await this.internal.agents.get(auth, id);
      if (current.status !== 'awaiting_approval' || !current.plan?.length) throw new ConflictException('This run is not awaiting plan approval');
      steps = current.plan.map((s) => ({ id: s.id, title: s.title, kind: s.kind, ...(s.detail !== undefined ? { detail: s.detail } : {}) }));
    }
    await this.internal.agents.approve(auth, id, { steps });
    return this.run(auth, id);
  }

  @Post(':id/cancel')
  @HttpCode(202)
  @Scope('agents')
  async cancel(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1AgentRunDTO> {
    await this.internal.agents.cancel(auth, id);
    return this.run(auth, id);
  }
}
