import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

const API = process.env.API_URL ?? 'http://localhost:4000';

export default function config(phase: string): NextConfig {
  return {
    reactStrictMode: true,
    // `next dev` keeps its own output folder, so `next build` / `next start` (`.next-build`) never overwrite a
    // running dev server's files.
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? '.next' : '.next-build',
    // Same-origin proxy so the session cookie is first-party. SSE passes through unbuffered.
    async rewrites() {
      return [{ source: '/api/:path*', destination: `${API}/api/:path*` }];
    },
    experimental: { proxyTimeout: 600_000 },
  };
}
