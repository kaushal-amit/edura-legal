import { Module } from '@nestjs/common';
import { SecurityController } from './security.controller.js';
import { SecurityService } from './security.service.js';

// Phase 5 — Enterprise hardening (agent S): customer-managed keys, region, DLP, SIEM export, usage limits, dashboard.
// The process-wide hooks (prompt filter, usage guard, key resolver, storage routing) are installed by
// registerSecurityHooks() from ./hooks.ts, called once at bootstrap (API main.ts and the worker main.ts).
@Module({ controllers: [SecurityController], providers: [SecurityService] })
export class SecurityModule {}
