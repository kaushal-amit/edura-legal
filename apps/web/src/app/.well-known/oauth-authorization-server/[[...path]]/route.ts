// Phase 11 — B2: OAuth metadata for the hosted MCP server, served at the web origin too (the web app proxies /api to
// the API, so MCP clients that connect to https://<web>/api/mcp discover the metadata here). The API builds the URLs
// from the forwarded host, which it trusts only for the configured web origins (WEB_ORIGIN).
import { proxyWellKnown } from '../../proxy';

export const dynamic = 'force-dynamic';

export function GET(req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  return proxyWellKnown(req, 'oauth-authorization-server', ctx.params);
}
