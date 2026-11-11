/** Unit tests that need no database: validation pipe, IP matching, guards (with mocked contexts). */
import { createRequire } from 'node:module';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { ZodValidationPipe } = require('../dist/common/zod.pipe.js') as typeof import('../src/common/zod.pipe.js');
const { ipMatches, IpAllowlistGuard, RolesGuard, SessionGuard, hashToken, sessionTokenFrom } =
  require('../dist/common/guards.js') as typeof import('../src/common/guards.js');
const { modelsFor, contentDisposition } = require('../dist/common/mappers.js') as typeof import('../src/common/mappers.js');
const { Reflector } = require('@nestjs/core') as typeof import('@nestjs/core');

function ctx(req: Record<string, unknown>, meta: Record<string, unknown> = {}) {
  const handler = () => undefined;
  for (const [k, v] of Object.entries(meta)) Reflect.defineMetadata(k, v, handler);
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as never;
}
const authOf = (role: string, ipAllowlist: string[] = [], ip = '10.0.0.5') => ({
  role, ip, user: { id: 'u' }, workspace: { id: 'w', settings: { ipAllowlist } },
});

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(z.object({ name: z.string().min(1), n: z.number().default(3) }));

  it('returns parsed data with defaults applied', () => {
    expect(pipe.transform({ name: 'a' })).toEqual({ name: 'a', n: 3 });
  });

  it('throws a 400 with the failing path in the message', () => {
    try {
      pipe.transform({ name: '' });
      expect.unreachable();
    } catch (e) {
      const err = e as { getStatus(): number; getResponse(): { statusCode: number; message: string } };
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse().statusCode).toBe(400);
      expect(err.getResponse().message).toContain('name');
    }
  });

  it('treats a missing body as an empty object', () => {
    expect(new ZodValidationPipe(z.object({ title: z.string().optional() })).transform(undefined)).toEqual({});
  });
});

describe('ipMatches', () => {
  it('matches exact addresses, IPv4-mapped IPv6 and CIDR ranges', () => {
    expect(ipMatches('203.0.113.7', '203.0.113.7')).toBe(true);
    expect(ipMatches('::ffff:203.0.113.7', '203.0.113.7')).toBe(true);
    expect(ipMatches('203.0.113.8', '203.0.113.7')).toBe(false);
    expect(ipMatches('10.1.2.3', '10.0.0.0/8')).toBe(true);
    expect(ipMatches('11.1.2.3', '10.0.0.0/8')).toBe(false);
    expect(ipMatches('192.168.1.130', '192.168.1.128/25')).toBe(true);
    expect(ipMatches('192.168.1.120', '192.168.1.128/25')).toBe(false);
    expect(ipMatches('1.2.3.4', '0.0.0.0/0')).toBe(true);
    expect(ipMatches('::1', '::1')).toBe(true);
    expect(ipMatches('1.2.3.4', 'garbage/99')).toBe(false);
    expect(ipMatches('1.2.3.4', '')).toBe(false);
  });
});

describe('IpAllowlistGuard', () => {
  const guard = new IpAllowlistGuard();
  it('allows everything when the list is empty or the route is public', () => {
    expect(guard.canActivate(ctx({ auth: authOf('member') }))).toBe(true);
    expect(guard.canActivate(ctx({}))).toBe(true);
  });
  it('enforces a non-empty list', () => {
    expect(guard.canActivate(ctx({ auth: authOf('member', ['10.0.0.0/24']) }))).toBe(true);
    expect(() => guard.canActivate(ctx({ auth: authOf('owner', ['192.0.2.1']) }))).toThrow(/not allowed/);
  });
});

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  it('lets viewers read but not write', () => {
    expect(guard.canActivate(ctx({ method: 'GET', auth: authOf('viewer') }))).toBe(true);
    expect(() => guard.canActivate(ctx({ method: 'POST', auth: authOf('viewer') }))).toThrow(/read-only/);
    expect(() => guard.canActivate(ctx({ method: 'DELETE', auth: authOf('viewer') }))).toThrow(/read-only/);
    expect(guard.canActivate(ctx({ method: 'POST', auth: authOf('member') }))).toBe(true);
  });
  it('honours @AllowViewer and @Roles metadata', () => {
    expect(guard.canActivate(ctx({ method: 'POST', auth: authOf('viewer') }, { 'edura:allow-viewer': true }))).toBe(true);
    expect(() => guard.canActivate(ctx({ method: 'GET', auth: authOf('member') }, { 'edura:roles': ['owner', 'admin'] }))).toThrow(/permission/);
    expect(guard.canActivate(ctx({ method: 'GET', auth: authOf('admin') }, { 'edura:roles': ['owner', 'admin'] }))).toBe(true);
  });
});

describe('SessionGuard', () => {
  const guard = new SessionGuard(new Reflector());
  it('skips public routes and rejects requests without a cookie', async () => {
    await expect(guard.canActivate(ctx({ cookies: {} }, { 'edura:public': true }))).resolves.toBe(true);
    await expect(guard.canActivate(ctx({ cookies: {} }))).rejects.toThrow(/Not authenticated/);
    await expect(guard.canActivate(ctx({}))).rejects.toThrow(/Not authenticated/);
  });
  it('reads the session token from the cookie, or from a bearer header (add-ins)', () => {
    const tok = 'a'.repeat(64);
    expect(sessionTokenFrom({ cookies: { edura_session: 'cookie-token' }, headers: { authorization: `Bearer ${tok}` } })).toBe('cookie-token');
    expect(sessionTokenFrom({ cookies: {}, headers: { authorization: `Bearer ${tok.toUpperCase()}` } })).toBe(tok);
    expect(sessionTokenFrom({ headers: { authorization: 'Bearer short' } })).toBeNull();
    expect(sessionTokenFrom({ headers: { authorization: `Basic ${tok}` } })).toBeNull();
    expect(sessionTokenFrom({})).toBeNull();
  });
  it('hashes tokens with sha256', () => {
    expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('helpers', () => {
  it('falls back to the closest allowed model tier', () => {
    const all = modelsFor(['deep', 'standard', 'fast']);
    expect(new Set(Object.values(all)).size).toBe(3);
    const capped = modelsFor(['standard', 'fast']);
    expect(capped.deep).toBe(all.standard);
    expect(capped.fast).toBe(all.fast);
    expect(modelsFor(['fast']).deep).toBe(all.fast);
  });
  it('builds a header-safe Content-Disposition', () => {
    const h = contentDisposition('Vertrag "§5" ü.docx');
    expect(h).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    expect(h).not.toMatch(/filename="[^"]*"[^;]/);
  });
});
