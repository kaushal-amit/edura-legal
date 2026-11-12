// Phase 11 — B5: region directory, cross-region home-realm lookup, the sign-in redirect decision and the workspace's
// region for Settings. All lookups are by domain; nothing personal is sent to another region.
import { Controller, Get, HttpCode, HttpException, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { z } from 'zod';
import { eq, getDb, memberships, oidcConfigs, sql, ssoConfigs, users } from '@edura/db';
import {
  HomeRealmQuerySchema, ResolveRegionSchema,
  type HomeRealmAnswerDTO, type RegionDirectoryDTO, type ResolveRegionDTO, type WorkspaceRegionDTO,
} from '@edura/shared';
import { Auth, AllowViewer, Public, clientIp, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import {
  askRegion, decideHomeRealm, directoryDto, homeRealmHash, loadRegionConfig, rateLimited, type LocalMatch, type RegionConfig,
} from './regions.js';

const HASH_TTL_MS = 5 * 60_000;
let hashCache: { at: number; hashes: Set<string> } | null = null;

/** Hashes of every email domain this instance knows: members' domains and SSO / OIDC configured domains. */
async function localDomainHashes(): Promise<Set<string>> {
  if (hashCache && Date.now() - hashCache.at < HASH_TTL_MS) return hashCache.hashes;
  const db = getDb();
  const [members, saml, oidc] = await Promise.all([
    db.selectDistinct({ d: sql<string>`lower(split_part(${users.email}, '@', 2))` }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)),
    db.select({ domains: ssoConfigs.emailDomains }).from(ssoConfigs).where(eq(ssoConfigs.enabled, true)),
    db.select({ domains: oidcConfigs.emailDomains }).from(oidcConfigs).where(eq(oidcConfigs.enabled, true)),
  ]);
  const domains = new Set<string>();
  for (const m of members) if (m.d) domains.add(m.d);
  for (const r of [...saml, ...oidc]) for (const d of (r.domains ?? []) as string[]) if (d) domains.add(d.toLowerCase());
  const hashes = new Set([...domains].map(homeRealmHash));
  hashCache = { at: Date.now(), hashes };
  return hashes;
}

export function invalidateDomainHashes(): void { hashCache = null; }

async function localMatch(email: string, domain: string): Promise<LocalMatch> {
  const [u] = await getDb().select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
  if (u) return 'user';
  return (await localDomainHashes()).has(homeRealmHash(domain)) ? 'domain' : null;
}

function tooMany(req: Request, what: string, limit: number): void {
  if (rateLimited(`${what}:${clientIp(req) ?? 'unknown'}`, limit)) throw new HttpException('Too many requests; try again in a minute', HttpStatus.TOO_MANY_REQUESTS);
}

@Controller('regions')
export class RegionsController {
  /** Read per request so tests (and a config reload) see the current environment. */
  private config(): RegionConfig { return loadRegionConfig(); }

  @Public()
  @Get('directory')
  directory(): RegionDirectoryDTO {
    return directoryDto(this.config());
  }

  /** Called by the other regions: does an email domain (hash only) belong to this instance? */
  @Public()
  @Post('home-realm')
  @HttpCode(200)
  async homeRealm(@ZBody(HomeRealmQuerySchema) body: z.infer<typeof HomeRealmQuerySchema>, @Req() req: Request): Promise<HomeRealmAnswerDTO> {
    tooMany(req, 'home-realm', 120);
    const c = this.config();
    return { region: c.currentRegion, claimed: (await localDomainHashes()).has(body.domainHash) };
  }

  /** The sign-in page's email step: stay here, or go to the region the email's workspace lives in. */
  @Public()
  @Post('resolve')
  @HttpCode(200)
  async resolve(@ZBody(ResolveRegionSchema) body: z.infer<typeof ResolveRegionSchema>, @Req() req: Request): Promise<ResolveRegionDTO> {
    tooMany(req, 'resolve', 30);
    return decideHomeRealm({ email: body.email, config: this.config(), local: localMatch, ask: (r, h) => askRegion(r, h) });
  }

  /** Settings: the workspace's region and the regional API base URL for developers. */
  @AllowViewer()
  @Get('workspace')
  workspace(@Auth() auth: AuthContext): WorkspaceRegionDTO {
    const c = this.config();
    const region = auth.workspace.region || 'us';
    const entry = c.byId.get(region) ?? c.regions.find((r) => r.current) ?? null;
    return {
      region, instanceRegion: c.currentRegion, multiRegion: c.multiRegion,
      appUrl: entry?.appUrl ?? null, apiBaseUrl: entry ? `${entry.apiUrl}/v1` : null, regions: c.regions,
    };
  }
}
