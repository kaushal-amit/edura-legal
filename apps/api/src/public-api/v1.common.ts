import { applyDecorators, Controller, Injectable, UseFilters, UseGuards } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { MAX_FILE_BYTES } from '@edura/shared';
import { AgentBuilderController } from '../agent-builder/agent-builder.controller.js'; // Phase 8 — M
import { PlaybooksController } from '../contracts/playbooks.controller.js'; // Phase 8 — M
import { WorkflowsController } from '../workflows/workflows.controller.js'; // Phase 8 — M
import { AgentsController } from '../agents/agents.controller.js';
import { ContractsController } from '../contracts/contracts.controller.js';
import { FilesController } from '../files/files.controller.js';
import { GridsController } from '../grids/grids.controller.js';
import { ProjectsController } from '../projects/projects.controller.js';
import { ResearchController } from '../research/research.controller.js';
import { ThreadsController } from '../threads/threads.controller.js';
import { Public } from '../common/types.js';
import { ApiKeyGuard } from './api-key.guard.js';
import { V1ExceptionFilter } from './v1-exception.filter.js';

/** A /api/v1 controller: no session (API key instead), public error shape. */
export const V1Controller = (path: string) => applyDecorators(
  Controller(path ? `v1/${path}` : 'v1'),
  Public(),
  UseGuards(ApiKeyGuard),
  UseFilters(V1ExceptionFilter),
);

/** multipart `files`, kept in memory (same limits as the web upload). */
export const V1Uploads = (max = 100) => FilesInterceptor('files', max, { storage: memoryStorage(), limits: { fileSize: MAX_FILE_BYTES } });

/**
 * The internal controllers, called in-process with the key's AuthContext so the public API runs exactly the same
 * business logic (access checks, walls, DLP, auditing) as the web app; v1 only validates and maps the shapes.
 */
@Injectable()
export class Internal {
  constructor(private readonly moduleRef: ModuleRef) {}
  private get<T>(type: new (...args: never[]) => T): T { return this.moduleRef.get(type, { strict: false }); }
  get projects(): ProjectsController { return this.get(ProjectsController); }
  get files(): FilesController { return this.get(FilesController); }
  get threads(): ThreadsController { return this.get(ThreadsController); }
  get grids(): GridsController { return this.get(GridsController); }
  get contracts(): ContractsController { return this.get(ContractsController); }
  get research(): ResearchController { return this.get(ResearchController); }
  get agents(): AgentsController { return this.get(AgentsController); }
  // Phase 8 — M
  get customAgents(): AgentBuilderController { return this.get(AgentBuilderController); }
  get workflows(): WorkflowsController { return this.get(WorkflowsController); }
  get playbooks(): PlaybooksController { return this.get(PlaybooksController); }
}

export const list = <T>(data: T[]) => ({ data });
