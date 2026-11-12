// Phase 8 — M: SCIM profile attributes (job title, practice area, department) used for usage breakdowns.
//   title                                                    (SCIM core)
//   urn:ietf:params:scim:schemas:extension:enterprise:2.0:User  { department }
//   practiceArea  or  urn:edura:params:scim:schemas:extension:profile:2.0:User { practiceArea }
import { and, eq, getDb, userProfileAttrs } from '@edura/db';

export const SCIM_ENTERPRISE_EXT = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
export const SCIM_EDURA_PROFILE_EXT = 'urn:edura:params:scim:schemas:extension:profile:2.0:User';

export interface ProfileChanges { jobTitle?: string; practiceArea?: string; department?: string }

const clean = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : v === null ? '' : '');

/** Reads one User key (already lower-cased) of a resource or PATCH value into `into`. Returns true when it was a profile key. */
export function readProfileKey(key: string, value: unknown, into: ProfileChanges): boolean {
  const lc = key.toLowerCase();
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  if (lc === 'title') { into.jobTitle = clean(value); return true; }
  if (lc === 'practicearea') { into.practiceArea = clean(value); return true; }
  if (lc === 'department') { into.department = clean(value); return true; }
  const ent = SCIM_ENTERPRISE_EXT.toLowerCase();
  const edu = SCIM_EDURA_PROFILE_EXT.toLowerCase();
  if (lc === ent || lc === edu) {
    for (const [k, v] of Object.entries(obj(value))) readProfileKey(k, v, into);
    return true;
  }
  for (const pre of [ent + ':', edu + ':']) {
    if (lc.startsWith(pre)) return readProfileKey(lc.slice(pre.length), value, into);
  }
  return false;
}

export async function saveProfileAttrs(workspaceId: string, userId: string, c: ProfileChanges, replace = false): Promise<boolean> {
  if (c.jobTitle === undefined && c.practiceArea === undefined && c.department === undefined && !replace) return false;
  const db = getDb();
  const [prev] = await db.select().from(userProfileAttrs).where(and(eq(userProfileAttrs.workspaceId, workspaceId), eq(userProfileAttrs.userId, userId))).limit(1);
  const next = {
    jobTitle: c.jobTitle ?? (replace ? '' : prev?.jobTitle ?? ''),
    practiceArea: c.practiceArea ?? (replace ? '' : prev?.practiceArea ?? ''),
    department: c.department ?? (replace ? '' : prev?.department ?? ''),
  };
  await db.insert(userProfileAttrs).values({ workspaceId, userId, ...next, source: 'scim' })
    .onConflictDoUpdate({ target: [userProfileAttrs.workspaceId, userProfileAttrs.userId], set: { ...next, source: 'scim', updatedAt: new Date() } });
  return true;
}

/** The attributes as a SCIM User fragment (omitted when empty). */
export async function profileResource(workspaceId: string, userId: string): Promise<Record<string, unknown>> {
  const [p] = await getDb().select().from(userProfileAttrs).where(and(eq(userProfileAttrs.workspaceId, workspaceId), eq(userProfileAttrs.userId, userId))).limit(1);
  if (!p) return {};
  const out: Record<string, unknown> = {};
  if (p.jobTitle) out.title = p.jobTitle;
  if (p.department) out[SCIM_ENTERPRISE_EXT] = { department: p.department };
  if (p.practiceArea) out[SCIM_EDURA_PROFILE_EXT] = { practiceArea: p.practiceArea };
  return out;
}
