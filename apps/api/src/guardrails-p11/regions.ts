// Phase 11 — B5: regional deployments. Each regional instance (US, EU, AU, …) runs this same code with
//   EDURA_REGION=<id>                         this instance's region
//   EDURA_REGION_DIRECTORY={"us":{"appUrl":"https://us.example","apiUrl":"https://us.example/api"},"eu":{…}}
// `apiUrl` is the API base including its /api prefix (the public API is at `${apiUrl}/v1`). Without EDURA_REGION, or with
// fewer than two regions, the deployment is single-region and sign-in behaves exactly as before.
// Home realm: instances answer whether an email DOMAIN belongs to them, given only its salted SHA-256 hash.
import { createHash } from 'node:crypto';
import type { HomeRealmAnswerDTO, RegionDirectoryDTO, RegionEntryDTO, ResolveRegionDTO } from '@edura/shared';

export interface RegionConfig extends RegionDirectoryDTO { byId: Map<string, RegionEntryDTO> }

const LABELS: Record<string, string> = {
  us: 'United States', eu: 'European Union', uk: 'United Kingdom', au: 'Australia', ca: 'Canada', jp: 'Japan', sg: 'Singapore', in: 'India', ch: 'Switzerland',
};

function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Parses the region settings. Invalid JSON or entries are ignored (logged once), never fatal. */
export function loadRegionConfig(env: Record<string, string | undefined> = process.env): RegionConfig {
  const current = env.EDURA_REGION?.trim().toLowerCase() || null;
  let raw: Record<string, unknown> = {};
  const text = env.EDURA_REGION_DIRECTORY?.trim();
  if (text) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
    } catch {
      console.warn('[regions] EDURA_REGION_DIRECTORY is not valid JSON; running single-region');
    }
  }
  const regions: RegionEntryDTO[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const id = key.trim().toLowerCase();
    if (!/^[a-z0-9-]{2,20}$/.test(id) || !value || typeof value !== 'object') continue;
    const v = value as { appUrl?: unknown; apiUrl?: unknown; label?: unknown };
    const appUrl = cleanUrl(v.appUrl);
    const apiUrl = cleanUrl(v.apiUrl) ?? (appUrl ? `${appUrl}/api` : null);
    if (!appUrl || !apiUrl) continue;
    const label = typeof v.label === 'string' && v.label.trim() ? v.label.trim().slice(0, 60) : LABELS[id] ?? id.toUpperCase();
    regions.push({ id, label, appUrl, apiUrl, current: id === current });
  }
  regions.sort((a, b) => Number(b.current) - Number(a.current) || a.id.localeCompare(b.id));
  const multiRegion = !!current && regions.length > 1 && regions.some((r) => r.current);
  return { currentRegion: current, multiRegion, regions, byId: new Map(regions.map((r) => [r.id, r])) };
}

export const directoryDto = (c: RegionConfig): RegionDirectoryDTO => ({ currentRegion: c.currentRegion, multiRegion: c.multiRegion, regions: c.regions });

export function emailDomainOf(email: string): string {
  const at = email.lastIndexOf('@');
  return at > 0 ? email.slice(at + 1).trim().toLowerCase() : '';
}

/** The value instances exchange instead of the domain itself. */
export function homeRealmHash(domain: string): string {
  return createHash('sha256').update(`edura-home-realm:${domain.trim().toLowerCase()}`).digest('hex');
}

/** Consumer mail providers live in every region: they never decide the region on their own (only an existing account does). */
const PUBLIC_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.co.uk', 'icloud.com', 'me.com',
  'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'web.de', 'mail.com', 'zoho.com', 'yandex.com', 'hey.com', 'fastmail.com',
]);
export const isPublicMailDomain = (domain: string): boolean => PUBLIC_MAIL_DOMAINS.has(domain.toLowerCase());

export type LocalMatch = 'user' | 'domain' | null;

/**
 * Where should this email sign in? An account here wins; then a domain known here (SSO, or members with that domain);
 * then the first other region that claims the domain hash (asked in parallel, each with a timeout). Unknown → here.
 */
export async function decideHomeRealm(a: {
  email: string;
  config: RegionConfig;
  local: (email: string, domain: string) => Promise<LocalMatch>;
  ask: (region: RegionEntryDTO, domainHash: string) => Promise<HomeRealmAnswerDTO | null>;
  /** The page the redirect lands on in the other region. */
  loginPath?: string;
}): Promise<ResolveRegionDTO> {
  const here: ResolveRegionDTO = { region: a.config.currentRegion, local: true, redirectUrl: null };
  if (!a.config.multiRegion) return here;
  const email = a.email.trim().toLowerCase();
  const domain = emailDomainOf(email);
  if (!domain) return here;
  const local = await a.local(email, domain);
  if (local === 'user' || (local === 'domain' && !isPublicMailDomain(domain))) return here;
  if (isPublicMailDomain(domain)) return here;
  const hash = homeRealmHash(domain);
  const others = a.config.regions.filter((r) => !r.current);
  const answers = await Promise.all(others.map(async (r) => {
    try { return { r, ans: await a.ask(r, hash) }; } catch { return { r, ans: null }; }
  }));
  const hit = answers.find((x) => x.ans?.claimed);
  if (!hit) return here;
  const url = new URL(a.loginPath ?? '/login', `${hit.r.appUrl}/`);
  url.searchParams.set('region', a.config.currentRegion ?? '');
  return { region: hit.r.id, local: false, redirectUrl: url.toString() };
}

/** The production `ask`: POST {apiUrl}/regions/home-realm with only the domain hash. */
export async function askRegion(region: RegionEntryDTO, domainHash: string, timeoutMs = 2500): Promise<HomeRealmAnswerDTO | null> {
  const res = await fetch(`${region.apiUrl}/regions/home-realm`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ domainHash }), signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
  });
  if (!res.ok) return null;
  const body = await res.json() as Partial<HomeRealmAnswerDTO>;
  return { region: typeof body.region === 'string' ? body.region : region.id, claimed: body.claimed === true };
}

// ───────────────────────── small per-IP limiter for the public endpoints ─────────────────────────

const windows = new Map<string, { start: number; n: number }>();
export function rateLimited(key: string, limit: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const w = windows.get(key);
  if (!w || now - w.start > windowMs) {
    windows.set(key, { start: now, n: 1 });
    if (windows.size > 10_000) windows.delete(windows.keys().next().value!);
    return false;
  }
  w.n++;
  return w.n > limit;
}
