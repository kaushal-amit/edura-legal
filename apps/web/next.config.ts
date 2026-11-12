import path from 'node:path';
import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import createNextIntlPlugin from 'next-intl/plugin';

// Phase 6: UI language (no locale in the URL; see src/i18n/request.ts).
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const API = process.env.API_URL ?? 'http://localhost:4000';

export default function config(phase: string): NextConfig {
  return withNextIntl({
    reactStrictMode: true,
    // Phase 12 hardening: don't advertise the framework; baseline security headers for direct (no-proxy) serving.
    poweredByHeader: false,
    async headers() {
      const base = [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        // Dictation uses the microphone on this origin only; nothing else needs camera, location or payment APIs.
        { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), payment=(), microphone=(self)' },
      ];
      return [
        // The Office add-in panes are framed by Office on another origin, so they are excluded from anti-framing.
        { source: '/((?!addin).*)', headers: [...base, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }] },
        { source: '/addin/:path*', headers: base },
      ];
    },
    // Phase 9: keep the dev-only Next.js indicator clear of the sidebar's user menu (bottom-left).
    devIndicators: { position: 'bottom-right' },
    // Phase 6 (deploy/docker/Dockerfile.web): a self-contained server bundle, traced from the monorepo root.
    // Opt-in with NEXT_OUTPUT=standalone (the Dockerfile sets it): writing it needs symlinks, which fail on Windows
    // without Developer Mode, so a normal local `next build` skips it.
    ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' as const } : {}),
    outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
    // Tracing and metrics stay Node modules loaded at runtime (instrumentation.ts), not bundled.
    serverExternalPackages: [
      '@edura/observability', '@opentelemetry/sdk-node', '@opentelemetry/exporter-trace-otlp-http', '@opentelemetry/instrumentation-http',
      '@opentelemetry/instrumentation-express', '@opentelemetry/instrumentation-ioredis', '@opentelemetry/instrumentation-undici', 'prom-client',
    ],
    // `next dev` keeps its own output folder, so `next build` / `next start` (`.next-build`) never overwrite a
    // running dev server's files.
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? '.next' : '.next-build',
    // Same-origin proxy so the session cookie is first-party. SSE passes through unbuffered.
    async rewrites() {
      return [{ source: '/api/:path*', destination: `${API}/api/:path*` }];
    },
    experimental: { proxyTimeout: 600_000 },
  });
}
