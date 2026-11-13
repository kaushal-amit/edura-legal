// Phase 2 — owned by the Identity agent. Zod request schemas + response DTOs for SAML SSO and SCIM 2.0.
import { z } from 'zod';

/** Roles that SSO just-in-time provisioning and SCIM may grant. Never 'owner' (break-glass) or 'guest'. */
// Phase 13 — L1: 'requester' lets SSO give everyone in the company domain an Ask Legal-only seat.
export const IDENTITY_PROVISION_ROLES = ['admin', 'member', 'viewer', 'requester'] as const;
export type IdentityProvisionRole = (typeof IDENTITY_PROVISION_ROLES)[number];

const DOMAIN_RE = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

export const IdentityEmailDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((d) => d.replace(/^@/, ''))
  .refine((d) => DOMAIN_RE.test(d), { message: 'Enter a domain such as firm.com' });

/** PUT /sso/config */
export const UpsertSsoConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    enforced: z.boolean().default(false),
    idpEntityId: z.string().trim().max(1024).default(''),
    idpSsoUrl: z.string().trim().max(2048).default(''),
    idpCertPem: z.string().trim().max(20_000).default(''),
    emailDomains: z.array(IdentityEmailDomainSchema).max(50).default([]),
    jitProvisioning: z.boolean().default(true),
    defaultRole: z.enum(IDENTITY_PROVISION_ROLES).default('member'),
  })
  .superRefine((v, ctx) => {
    if (v.idpSsoUrl) {
      let url: URL | null = null;
      try { url = new URL(v.idpSsoUrl); } catch { /* reported below */ }
      const localHttp = url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (!url || (url.protocol !== 'https:' && !localHttp)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['idpSsoUrl'], message: 'The IdP SSO URL must be an https:// URL' });
      }
    }
    if (v.enforced && !v.enabled) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['enforced'], message: 'Enable SSO before enforcing it' });
    }
    if (v.enabled) {
      if (!v.idpEntityId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['idpEntityId'], message: 'The IdP entity ID is required to enable SSO' });
      if (!v.idpSsoUrl) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['idpSsoUrl'], message: 'The IdP SSO URL is required to enable SSO' });
      if (!v.idpCertPem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['idpCertPem'], message: 'The IdP certificate is required to enable SSO' });
      if (v.emailDomains.length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['emailDomains'], message: 'Add at least one email domain to enable SSO' });
    }
  });
export type UpsertSsoConfigInput = z.infer<typeof UpsertSsoConfigSchema>;

export interface SsoCertificateInfoDTO {
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  /** SHA-256 fingerprint, colon separated. */
  fingerprint256: string;
  expired: boolean;
}

/** GET/PUT /sso/config */
export interface SsoConfigDTO {
  workspaceId: string;
  enabled: boolean;
  enforced: boolean;
  idpEntityId: string;
  idpSsoUrl: string;
  idpCertPem: string;
  emailDomains: string[];
  jitProvisioning: boolean;
  defaultRole: IdentityProvisionRole;
  updatedAt: string | null;
  certificate: SsoCertificateInfoDTO | null;
  /** Service provider details to paste into the IdP. */
  sp: {
    entityId: string;
    acsUrl: string;
    metadataUrl: string;
    loginUrl: string;
    /** Opens the IdP and reports the result on /sso/callback without signing anyone in. */
    testUrl: string;
  };
  scimBaseUrl: string;
}

/** POST /auth/sso/discover */
export const SsoDiscoverSchema = z.object({ email: z.string().trim().email() });
export interface SsoDiscoverDTO {
  ssoUrl: string | null;
  /** Phase 7: the workspace's sign-in message (Settings → Experience), when exactly one SSO workspace owns the domain. */
  loginMessage?: string | null;
  workspaceName?: string | null;
}

/** POST /scim/tokens */
export const CreateScimTokenSchema = z.object({ name: z.string().trim().min(1).max(120) });
export interface ScimTokenDTO {
  id: string;
  name: string;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
/** The token is returned once, at creation. Only its sha256 is stored. */
export interface ScimTokenCreatedDTO extends ScimTokenDTO { token: string }

/** Error codes the ACS endpoint reports to /sso/callback?error=… */
export const SSO_ERROR_CODES = [
  'not_configured', 'disabled', 'invalid_response', 'no_email', 'domain_not_allowed',
  'not_provisioned', 'deactivated', 'server_error',
] as const;
export type SsoErrorCode = (typeof SSO_ERROR_CODES)[number];
