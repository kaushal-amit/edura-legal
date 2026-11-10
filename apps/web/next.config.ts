import type { NextConfig } from 'next';

const API = process.env.API_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  reactStrictMode: true,
  // Same-origin proxy so the session cookie is first-party. SSE passes through unbuffered.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API}/api/:path*` }];
  },
  experimental: { proxyTimeout: 600_000 },
};
export default config;
