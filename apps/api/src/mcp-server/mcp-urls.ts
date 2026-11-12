// Phase 11 — B2: public URLs of the hosted MCP server and its OAuth endpoints.
//
// The server is reachable at the API origin and, through the web app's same-origin proxy, at the web origin.
// Metadata must name the URL the client actually used, so the base URL is:
//   MCP_PUBLIC_URL when set (production: one canonical origin);
//   else the forwarded origin when a trusted proxy (one of WEB_ORIGIN / API_PUBLIC_URL) forwarded the request;
//   else the request's own origin.
import { createHash, randomBytes } from 'node:crypto';
import type { Request } from 'express';

const trim = (s: string) => s.trim().replace(/\/+$/, '');

export const MCP_PATH = '/api/mcp';
export const PRM_PATH = '/.well-known/oauth-protected-resource';
export const ASM_PATH = '/.well-known/oauth-authorization-server';

/** The first web origin (where the consent page and links back to Edura live). */
export function webOrigin(): string {
  return trim((process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',').map((o) => o.trim()).find(Boolean) ?? 'http://localhost:3000');
}

/** Origins this deployment answers on (used to trust forwarded hosts and token audiences). */
export function knownOrigins(): Set<string> {
  const out = new Set<string>();
  for (const o of (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',')) if (o.trim()) out.add(trim(o).toLowerCase());
  for (const v of [process.env.API_PUBLIC_URL, process.env.MCP_PUBLIC_URL]) {
    if (!v?.trim()) continue;
    try { out.add(new URL(v.trim()).origin.toLowerCase()); } catch { /* ignore */ }
  }
  return out;
}

function first(h: string | string[] | undefined): string | undefined {
  const v = Array.isArray(h) ? h[0] : h;
  return v?.split(',')[0]?.trim() || undefined;
}

/** The origin clients reach this server on (no trailing slash). */
export function publicBase(req: Request): string {
  const configured = process.env.MCP_PUBLIC_URL?.trim();
  if (configured) return trim(configured);
  const fwdHost = first(req.headers['x-forwarded-host']);
  if (fwdHost) {
    // Next.js rewrites send x-forwarded-host without x-forwarded-proto: then try https first.
    const fwdProto = first(req.headers['x-forwarded-proto']);
    const known = knownOrigins();
    for (const proto of fwdProto ? [fwdProto] : ['https', 'http']) {
      const candidate = `${proto}://${fwdHost}`.toLowerCase();
      if (known.has(candidate)) return candidate;
    }
  }
  return `${req.protocol}://${req.get('host') ?? 'localhost'}`;
}

export const resourceUrl = (base: string) => base + MCP_PATH;
export const resourceMetadataUrl = (base: string) => base + PRM_PATH + MCP_PATH;

/** Whether `resource` (RFC 8707) names this server's MCP endpoint. */
export function isOurResource(resource: string, base: string): boolean {
  let u: URL;
  try { u = new URL(resource); } catch { return false; }
  if (u.pathname.replace(/\/+$/, '') !== MCP_PATH || u.search || u.hash) return false;
  const origin = u.origin.toLowerCase();
  return origin === base.toLowerCase() || knownOrigins().has(origin);
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newSecret = (prefix: string) => prefix + randomBytes(32).toString('base64url');
export const pkceS256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
