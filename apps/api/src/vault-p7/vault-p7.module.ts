import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ExportsController, ExportsService } from './exports.controller.js';
import { GovernanceController } from './governance.controller.js';
import { ProjectP7Controller } from './project-p7.controller.js';
import { GridPromptRedactionInterceptor } from './redact.interceptor.js';
import { RecycleController } from './recycle.controller.js';

// Phase 7 — C (Vault and governance): recycle bin, project controls, folder upload, file log export, retention preview,
// client-matter numbers and the admin Exports page. Registered in AppModule by the lead.
@Module({
  controllers: [RecycleController, ProjectP7Controller, GovernanceController, ExportsController],
  providers: [ExportsService, { provide: APP_INTERCEPTOR, useClass: GridPromptRedactionInterceptor }],
  exports: [ExportsService],
})
export class VaultP7Module {}
