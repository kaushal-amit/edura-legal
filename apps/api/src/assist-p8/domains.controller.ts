// Phase 8 — G (G16): preferred and blocked web-search domains. Admins set the workspace list; members add their own
// through the saved web filter (Assist → Sources → saved filters, `preferredDomains` / `blockedDomains`).
import { Controller, Get, Put } from '@nestjs/common';
import type { z } from 'zod';
import { DomainPrefsSchema, type DomainPrefsDTO } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

@Controller('assist/domain-prefs')
export class DomainPrefsController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @AllowViewer()
  async get(@Auth() auth: AuthContext): Promise<DomainPrefsDTO> {
    return ai().domainPrefsFor(auth.workspace.id, auth.user.id);
  }

  @Put()
  @Roles('owner', 'admin')
  async put(@Auth() auth: AuthContext, @ZBody(DomainPrefsSchema) body: z.infer<typeof DomainPrefsSchema>): Promise<DomainPrefsDTO> {
    const saved = await ai().saveWorkspaceDomainPrefs(auth.workspace.id, auth.user.id, body);
    await this.audit.log(auth, 'assist.domain_prefs', { type: 'workspace', id: auth.workspace.id }, { preferred: saved.preferred, blocked: saved.blocked });
    return ai().domainPrefsFor(auth.workspace.id, auth.user.id);
  }
}
