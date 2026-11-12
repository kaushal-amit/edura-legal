/** Phase 8 — P: pure checks for the sharing schemas and space constants (no database). */
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const shared = require('@edura/shared') as typeof import('@edura/shared');

describe('GrantShareSchema', () => {
  const parse = (v: unknown) => shared.GrantShareSchema.safeParse(v);
  it('accepts a user by email or id, a group by id, and the workspace with nothing else', () => {
    expect(parse({ principalType: 'user', email: 'a@b.com', permission: 'view' }).success).toBe(true);
    expect(parse({ principalType: 'user', principalId: '00000000-0000-4000-8000-000000000000' }).success).toBe(true);
    expect(parse({ principalType: 'group', principalId: '00000000-0000-4000-8000-000000000000', permission: 'edit' }).success).toBe(true);
    expect(parse({ principalType: 'workspace', level: 'run' }).success).toBe(true);
  });
  it('rejects a group without an id, a user without email or id, and unknown kinds or levels', () => {
    expect(parse({ principalType: 'group' }).success).toBe(false);
    expect(parse({ principalType: 'user' }).success).toBe(false);
    expect(parse({ principalType: 'everyone' }).success).toBe(false);
    expect(parse({ principalType: 'workspace', level: 'admin' }).success).toBe(false);
    expect(parse({ principalType: 'workspace', permission: 'owner' }).success).toBe(false);
  });
});

describe('share choices and space constants', () => {
  it('custom agents use levels; everything else view / edit', () => {
    expect(shared.shareChoices('custom_agent')).toEqual(['run', 'view', 'edit', 'full']);
    for (const t of shared.SHAREABLE_RESOURCE_TYPES.filter((x) => x !== 'custom_agent')) expect(shared.shareChoices(t)).toEqual(['view', 'edit']);
    expect(shared.isShareableResourceType('space')).toBe(false);
    expect(shared.isShareableResourceType('playbook')).toBe(true);
  });
  it('spaces have a space_admin role and the new resource types', () => {
    expect(shared.SPACE_MEMBER_ROLES).toContain('space_admin');
    for (const t of ['document', 'custom_agent', 'playbook', 'workflow']) expect(shared.SPACE_RESOURCE_TYPES).toContain(t);
    expect(shared.LinkSpaceGuestGroupSchema.safeParse({ groupId: '00000000-0000-4000-8000-000000000000', externalDomain: 'Acme.COM' }).data?.externalDomain).toBe('acme.com');
    expect(shared.LinkSpaceGuestGroupSchema.safeParse({ groupId: '00000000-0000-4000-8000-000000000000', externalDomain: 'not a domain' }).success).toBe(false);
  });
});
