// Phase 5 — data residency: the workspace region selects the storage root/bucket and the model endpoint.
import { count, eq, files, getDb, workspaces } from '@edura/db';
// Not (yet) re-exported from the @edura/retrieval index (frozen); see the integration note in the S report.
import { describeRegionStorage } from '@edura/retrieval/dist/storage.js';
import { SECURITY_REGIONS, type RegionLocationDTO, type SecurityRegion } from '@edura/shared';

const REGION_TTL_MS = 60_000;
const regionCache = new Map<string, { at: number; region: string | null }>();
export function invalidateWorkspaceRegion(workspaceId?: string): void {
  if (workspaceId) regionCache.delete(workspaceId); else regionCache.clear();
}

/** Storage-routing resolver (registered with setStorageRegionResolver). */
export async function workspaceRegion(workspaceId: string): Promise<string | null> {
  const hit = regionCache.get(workspaceId);
  if (hit && Date.now() - hit.at < REGION_TTL_MS) return hit.region;
  const [ws] = await getDb().select({ region: workspaces.region }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const region = ws?.region ?? null;
  regionCache.set(workspaceId, { at: Date.now(), region });
  return region;
}

const DEFAULT_ANTHROPIC = 'https://api.anthropic.com';

/** ANTHROPIC_BASE_URL_<REGION>, falling back to ANTHROPIC_BASE_URL, then null (the SDK default). */
export function modelEndpointForRegion(region: string | null | undefined): string | null {
  const r = (region ?? '').toUpperCase();
  const specific = r ? process.env[`ANTHROPIC_BASE_URL_${r}`]?.trim() : '';
  return specific || process.env.ANTHROPIC_BASE_URL?.trim() || null;
}

/** For the model-endpoint hook (once the llm layer exposes one): the base URL for a call's workspace. */
export async function modelEndpointForWorkspace(workspaceId: string): Promise<string | null> {
  return modelEndpointForRegion(await workspaceRegion(workspaceId));
}

export function regionLocation(region: SecurityRegion): RegionLocationDTO {
  const s = describeRegionStorage(region);
  const r = region.toUpperCase();
  const specific = process.env[`ANTHROPIC_BASE_URL_${r}`]?.trim();
  return {
    region,
    storageDriver: s.driver,
    storageLocation: s.location,
    storageRegional: s.regional,
    modelEndpoint: specific || process.env.ANTHROPIC_BASE_URL?.trim() || DEFAULT_ANTHROPIC,
    modelRegional: !!specific,
  };
}

export const allRegionLocations = (): RegionLocationDTO[] => SECURITY_REGIONS.map(regionLocation);

export async function workspaceFileCount(workspaceId: string): Promise<number> {
  const [r] = await getDb().select({ n: count() }).from(files).where(eq(files.workspaceId, workspaceId));
  return Number(r?.n ?? 0);
}
