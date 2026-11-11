import { Module } from '@nestjs/common';
import { ContractsService } from '../contracts/contracts.service.js';
import { AddinController } from './addin.controller.js';

// Phase 3 — Word and Outlook add-ins: edit suggestions, playbook review, email summary / reply drafts, save to Vault.
// Pairing and bearer-token auth live in auth/addin-auth.controller.ts (lead). ContractsService is stateless
// (it wraps AccessService), so the add-in reuses it for playbook access without importing ContractsModule.
@Module({ controllers: [AddinController], providers: [ContractsService] })
export class AddinModule {}
