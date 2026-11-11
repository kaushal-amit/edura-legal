import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** Thrown when a connector URL is not allowed (bad scheme, private network target, …). */
export class ConnectorUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectorUrlError';
  }
}

export type Resolver = (hostname: string) => Promise<string[]>;

const defaultResolver: Resolver = async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

/** localhost / 127.0.0.1 / ::1 are accepted only in development (NODE_ENV !== 'production'), or when CONNECTORS_ALLOW_LOCALHOST=true. */
export function connectorLocalhostAllowed(): boolean {
  const flag = process.env.CONNECTORS_ALLOW_LOCALHOST?.trim().toLowerCase();
  if (flag === 'true' || flag === '1') return true;
  if (flag === 'false' || flag === '0') return false;
  return process.env.NODE_ENV !== 'production';
}

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, p) => ((acc << 8) + Number(p)) >>> 0, 0);
}

function inV4(ip: number, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ip & mask) === (v4ToInt(base) & mask);
}

/** Expand an IPv6 literal to 8 hextets (handles "::" and an embedded dotted IPv4 tail). */
function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const n = v4ToInt(v4[1]!);
    s = s.slice(0, -v4[1]!.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const parts = [...head, ...Array(fill).fill('0'), ...tail];
  if (parts.length !== 8) return null;
  const out = parts.map((p) => parseInt(p || '0', 16));
  return out.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff) ? null : out;
}

export type AddressClass = 'public' | 'loopback' | 'private' | 'link-local' | 'reserved';

/** Classify an IP literal. Anything that is not clearly public is treated as non-public. */
export function classifyAddress(ip: string): AddressClass {
  const fam = isIP(ip.replace(/^\[|\]$/g, '').split('%')[0]!);
  if (fam === 4) {
    const n = v4ToInt(ip);
    if (inV4(n, '127.0.0.0', 8)) return 'loopback';
    if (inV4(n, '10.0.0.0', 8) || inV4(n, '172.16.0.0', 12) || inV4(n, '192.168.0.0', 16) || inV4(n, '100.64.0.0', 10)) return 'private';
    if (inV4(n, '169.254.0.0', 16)) return 'link-local';
    if (inV4(n, '0.0.0.0', 8) || inV4(n, '192.0.0.0', 24) || inV4(n, '192.0.2.0', 24) || inV4(n, '198.18.0.0', 15)
      || inV4(n, '198.51.100.0', 24) || inV4(n, '203.0.113.0', 24) || inV4(n, '224.0.0.0', 4) || inV4(n, '240.0.0.0', 4)) return 'reserved';
    return 'public';
  }
  if (fam === 6) {
    const h = expandV6(ip);
    if (!h) return 'reserved';
    // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::/96): judge the embedded IPv4.
    const embedded = (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && (h[5] === 0xffff || h[5] === 0))
      || (h[0] === 0x64 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0);
    if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return 'loopback';
    if (h.every((x) => x === 0)) return 'reserved';
    if (embedded) {
      const v4 = `${h[6]! >>> 8}.${h[6]! & 0xff}.${h[7]! >>> 8}.${h[7]! & 0xff}`;
      return classifyAddress(v4);
    }
    if ((h[0]! & 0xffc0) === 0xfe80) return 'link-local';
    if ((h[0]! & 0xfe00) === 0xfc00) return 'private';
    if ((h[0]! & 0xffc0) === 0xfec0) return 'private'; // deprecated site-local
    if ((h[0]! & 0xff00) === 0xff00) return 'reserved'; // multicast
    if (h[0] === 0x2001 && h[1] === 0x0db8) return 'reserved'; // documentation
    return 'public';
  }
  return 'reserved';
}

function isLocalhostName(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost');
}

export interface SafeUrlOptions {
  /** Defaults to connectorLocalhostAllowed(). */
  allowLocalhost?: boolean;
  /** DNS resolver (tests inject one). */
  resolve?: Resolver;
}

/**
 * SSRF guard for connector URLs. Accepts only https:// (plus http://localhost / loopback in development),
 * no embedded credentials, and rejects any hostname that resolves to a private, link-local, reserved or
 * (outside development) loopback address. Every resolved address must be acceptable.
 */
export async function assertSafeConnectorUrl(raw: string, opts: SafeUrlOptions = {}): Promise<URL> {
  const allowLocal = opts.allowLocalhost ?? connectorLocalhostAllowed();
  let url: URL;
  try { url = new URL(raw); } catch { throw new ConnectorUrlError('Not a valid URL'); }
  if (url.username || url.password) throw new ConnectorUrlError('URLs with embedded credentials are not allowed; use the Authorization field');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ConnectorUrlError('Only https:// URLs are allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new ConnectorUrlError('The URL has no host');

  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else if (isLocalhostName(host)) addresses = ['127.0.0.1'];
  else {
    try { addresses = await (opts.resolve ?? defaultResolver)(host); } catch { throw new ConnectorUrlError(`Could not resolve ${host}`); }
    if (!addresses.length) throw new ConnectorUrlError(`Could not resolve ${host}`);
  }
  const loopbackOnly = assertAllowedAddresses(addresses, allowLocal);
  if (url.protocol === 'http:' && !(loopbackOnly && allowLocal)) {
    throw new ConnectorUrlError('Only https:// URLs are allowed (http:// is accepted for localhost in development only)');
  }
  return url;
}

/** Throws unless every address is public (or loopback, when allowed). Returns whether all are loopback. */
export function assertAllowedAddresses(addresses: string[], allowLocal: boolean): boolean {
  const classes = addresses.map(classifyAddress);
  for (const c of classes) {
    if (c === 'public') continue;
    if (c === 'loopback' && allowLocal) continue;
    if (c === 'loopback') throw new ConnectorUrlError('Connectors cannot target localhost in production');
    throw new ConnectorUrlError(`Connectors cannot target ${c} network addresses`);
  }
  return classes.every((c) => c === 'loopback');
}

type LookupAddress = { address: string; family: number };
type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
/** Signature of the `lookup` option of net.connect / tls.connect (used by undici's connector). */
export type ConnectLookup = (hostname: string, options: { all?: boolean; family?: number | string }, callback: LookupCallback) => void;

/**
 * DNS lookup for the connection itself: resolves the host, applies the same address rules as
 * assertSafeConnectorUrl, and hands the socket exactly the addresses that were checked. This closes
 * the DNS-rebinding window between the URL check and the connect (the name is not resolved twice).
 * IP-literal hosts never reach a lookup; assertSafeConnectorUrl checks those before each request.
 */
export function pinnedLookup(opts: SafeUrlOptions = {}): ConnectLookup {
  const allowLocal = opts.allowLocalhost ?? connectorLocalhostAllowed();
  return (hostname, options, callback) => {
    const host = hostname.replace(/^\[|\]$/g, '');
    const resolved: Promise<string[]> = isIP(host) ? Promise.resolve([host])
      : isLocalhostName(host) ? Promise.resolve(['127.0.0.1'])
        : (opts.resolve ?? defaultResolver)(host);
    resolved.then((addresses) => {
      if (!addresses.length) throw new ConnectorUrlError(`Could not resolve ${host}`);
      assertAllowedAddresses(addresses, allowLocal);
      const list = addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
      if (options.all) callback(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    }).catch((err: unknown) => {
      const e = (err instanceof ConnectorUrlError ? err : new ConnectorUrlError(`Could not resolve ${host}`)) as NodeJS.ErrnoException;
      callback(e, '', 4);
    });
  };
}
