import { PutContractPartySchema, type PartyInput } from '@edura/shared';

/** Phase 14 — P1: the contract upload's optional "We act for" multipart fields (ourParty, ourRole, ourRoleOther). */
export function partyFromFields(name: unknown, role: unknown, roleOther: unknown): PartyInput | null {
  const r = PutContractPartySchema.safeParse({
    name: typeof name === 'string' ? name : '', role: typeof role === 'string' && role ? role : null, roleOther: typeof roleOther === 'string' ? roleOther : '',
  });
  return r.success && r.data.name ? { name: r.data.name, role: r.data.role, roleOther: r.data.roleOther } : null;
}
