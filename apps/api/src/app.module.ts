import { Module } from '@nestjs/common';
import { AdminController } from './admin/admin.controller.js';
import { AgentsController } from './agents/agents.controller.js';
import { AssistController } from './assist/assist.controller.js';
import { AuthController } from './auth/auth.controller.js';
import { CommonModule } from './common/common.module.js';
import { FilesController } from './files/files.controller.js';
import { GridsController } from './grids/grids.controller.js';
import { HealthController } from './health/health.controller.js';
import { LibraryController } from './library/library.controller.js';
import { MemoriesController } from './memories/memories.controller.js';
import { ProjectsController } from './projects/projects.controller.js';
import { SourcesController } from './sources/sources.controller.js';
import { ThreadsController } from './threads/threads.controller.js';
import { WorkflowsController } from './workflows/workflows.controller.js';

@Module({ controllers: [AuthController] })
export class AuthModule {}
@Module({ controllers: [ThreadsController] })
export class ThreadsModule {}
@Module({ controllers: [AssistController] })
export class AssistModule {}
@Module({ controllers: [ProjectsController] })
export class ProjectsModule {}
@Module({ controllers: [FilesController] })
export class FilesModule {}
@Module({ controllers: [GridsController] })
export class GridsModule {}
@Module({ controllers: [WorkflowsController] })
export class WorkflowsModule {}
@Module({ controllers: [AgentsController] })
export class AgentsModule {}
@Module({ controllers: [SourcesController] })
export class SourcesModule {}
@Module({ controllers: [LibraryController] })
export class LibraryModule {}
@Module({ controllers: [MemoriesController] })
export class MemoriesModule {}
@Module({ controllers: [AdminController] })
export class AdminModule {}
@Module({ controllers: [HealthController] })
export class HealthModule {}

@Module({
  imports: [
    CommonModule, AuthModule, ThreadsModule, AssistModule, ProjectsModule, FilesModule, GridsModule,
    WorkflowsModule, AgentsModule, SourcesModule, LibraryModule, MemoriesModule, AdminModule, HealthModule,
  ],
})
export class AppModule {}
