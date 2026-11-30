import path from 'node:path';
import { API_PREFIX } from '@qa/core';
import type { NextConfig } from 'next';
import { z } from 'zod';

/**
 * Base URL of the NestJS API behind the API_PREFIX rewrite: `API_URL` from apps/web/.env locally, a
 * build arg in Docker. There is no default because a guessed URL proxies to the wrong API. Next
 * evaluates the rewrites in `next dev`, `next build` and `next typegen`, so all three need it.
 */
function apiUrl(): string {
  const parsed = z.url({ protocol: /^https?$/ }).safeParse(process.env.API_URL);
  if (!parsed.success) {
    throw new Error(
      'API_URL must be the http(s) base URL of the API; copy apps/web/.env.example to apps/web/.env',
    );
  }
  return parsed.data.replace(/\/$/, '');
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Self-contained server bundle for the Docker image; tracing starts at the monorepo root so
  // workspace packages (@qa/core) are included.
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  // Browser calls stay same-origin (/<API_PREFIX>/...), so the session cookie is first-party and no CORS
  // is needed. In production the load balancer routes /api to the API service directly.
  async rewrites() {
    return [{ source: `/${API_PREFIX}/:path*`, destination: `${apiUrl()}/${API_PREFIX}/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
