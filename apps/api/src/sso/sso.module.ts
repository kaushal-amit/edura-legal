import { Module } from '@nestjs/common';
import { SsoController } from './sso.controller.js';
import { OidcController } from './oidc.controller.js';

// Phase 2 — Identity agent (SAML SSO): admin config, SP metadata, SP-initiated login, ACS.
// Phase 8 — S: OpenID Connect (authorisation code + PKCE) alongside SAML.
@Module({ controllers: [SsoController, OidcController], providers: [] })
export class SsoModule {}
