import { Module } from '@nestjs/common';
import { AssistConfirmController } from './assist-confirm.controller.js';
import { AuthPolicyController, MfaController } from './mfa.controller.js';
import { PasswordController } from './password.js';

// Phase 8 — S (security and governance): MFA, sign-in policy, password change / reset, Assist connector confirmations.
// Imported by SecurityModule (already registered in AppModule). OIDC lives in SsoModule; connector pinning in ConnectorsModule.
@Module({ controllers: [MfaController, AuthPolicyController, PasswordController, AssistConfirmController] })
export class SecurityP8Module {}
