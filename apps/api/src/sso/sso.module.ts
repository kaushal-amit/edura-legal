import { Module } from '@nestjs/common';
import { SsoController } from './sso.controller.js';

// Phase 2 — Identity agent (SAML SSO): admin config, SP metadata, SP-initiated login, ACS.
@Module({ controllers: [SsoController], providers: [] })
export class SsoModule {}
