// Phase 11 — agent B2: Edura as a hosted MCP server (Streamable HTTP + OAuth 2.1).
//
// External assistants (Claude and other MCP clients) connect to `/api/mcp`, send the user through a browser
// consent page (`/oauth/authorize` in the web app) and then call five tools with that user's permissions.
// Browser-safe: no Node imports (the web app imports this module).
import { z } from 'zod';

/** OAuth scopes an MCP client can ask for. `edura.assist` covers ask / ask_source / list_sources; `edura.vault` covers the Vault tools. */
export const MCP_SCOPES = ['edura.assist', 'edura.vault'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];
export const MCP_SCOPE_TOOLS: Record<McpScope, string[]> = {
  'edura.assist': ['ask', 'ask_source', 'list_sources'],
  'edura.vault': ['list_vaults', 'ask_vault'],
};
export const MCP_TOOL_NAMES = ['ask', 'ask_source', 'list_sources', 'list_vaults', 'ask_vault'] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** Access tokens live one hour; refresh tokens rotate on every use and expire after 30 days without use. */
export const MCP_ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const MCP_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const MCP_AUTH_CODE_TTL_SECONDS = 5 * 60;

/** Parses a space-separated scope string; unknown scopes are dropped, and an empty request means every scope. */
export function parseMcpScopes(raw: string | null | undefined): McpScope[] {
  const asked = (raw ?? '').split(/\s+/).filter(Boolean);
  if (!asked.length) return [...MCP_SCOPES];
  return MCP_SCOPES.filter((s) => asked.includes(s));
}

/**
 * Admin redirect URI patterns: `*` matches any run of characters except `/` in the host part and anything in
 * the path. An empty list allows any https URI and loopback http URIs.
 */
export function redirectUriAllowed(uri: string, patterns: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  const loopback = u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !loopback) return false;
  if (!patterns.length) return true;
  return patterns.some((p) => {
    const re = new RegExp('^' + p.trim().split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
    return re.test(uri);
  });
}

// ───────────────────────── Settings (admin) ─────────────────────────

export const McpSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Allowed client redirect URIs (exact or with `*`), one per entry. Empty = any https or loopback URI. */
  redirectPatterns: z.array(z.string().trim().min(1).max(500)
    .refine((s) => /^https?:\/\//i.test(s), { message: 'validation.url' })).max(50),
});
export type McpSettingsInput = z.infer<typeof McpSettingsSchema>;

export interface McpSettingsDTO {
  enabled: boolean;
  redirectPatterns: string[];
  /** The URL to add in an MCP client. */
  serverUrl: string;
  /** Where clients find the OAuth metadata. */
  resourceMetadataUrl: string;
  authorizationServerUrl: string;
  scopes: { id: McpScope; tools: string[] }[];
  tools: { name: McpToolName; scope: McpScope }[];
  updatedAt: string | null;
}

// ───────────────────────── Consent page ─────────────────────────

/** The OAuth authorization request, as the consent page received it (query string of /oauth/authorize). */
export const McpAuthorizeRequestSchema = z.object({
  response_type: z.string().max(40),
  client_id: z.string().min(1).max(200),
  redirect_uri: z.string().min(1).max(2000),
  code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.string().max(10),
  state: z.string().max(2000).optional(),
  scope: z.string().max(500).optional(),
  resource: z.string().max(2000).optional(),
});
export type McpAuthorizeRequest = z.infer<typeof McpAuthorizeRequestSchema>;

export const McpConsentDecisionSchema = McpAuthorizeRequestSchema.extend({ approve: z.boolean() });
export type McpConsentDecision = z.infer<typeof McpConsentDecisionSchema>;

export interface McpConsentDTO {
  client: { id: string; name: string; uri: string | null; logoUri: string | null; redirectHost: string };
  scopes: McpScope[];
  workspace: { id: string; name: string };
  user: { name: string; email: string };
  /** Already approved earlier with the same (or wider) scopes. */
  previouslyApproved: boolean;
}

export interface McpConsentResultDTO { redirectTo: string }

// ───────────────────────── Connected assistants ─────────────────────────

export interface McpGrantDTO {
  id: string;
  client: { id: string; name: string; uri: string | null };
  user: { id: string; name: string; email: string };
  scopes: McpScope[];
  createdAt: string;
  lastUsedAt: string | null;
  /** The caller's own grant (members only see their own). */
  mine: boolean;
}
