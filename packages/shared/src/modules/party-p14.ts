// Phase 14 — P1: the party we act for ("We act for"). Recorded on matters (client party + role), on contracts (which
// named party is ours, detected at upload and confirmed) and as a workspace default (in-house: the company's legal
// entity). Reviews, redlines, Assist answers, grids, research and chronologies take that side; when it is unknown
// they say they are answering neutrally.
import { z } from 'zod';

export const PARTY_ROLES = [
  'customer', 'supplier', 'licensor', 'licensee', 'employer', 'employee', 'buyer', 'seller',
  'landlord', 'tenant', 'claimant', 'defendant', 'other',
] as const;
export type PartyRole = (typeof PARTY_ROLES)[number];

/** Where the effective party came from (most specific first). */
export const PARTY_SOURCES = ['contract', 'review', 'matter', 'workspace'] as const;
export type PartySource = (typeof PARTY_SOURCES)[number];

/** Finding stance towards the party we act for ('unknown' when the review is neutral). */
export const FINDING_STANCES = ['favourable', 'balanced', 'unfavourable', 'unknown'] as const;
export type FindingStance = (typeof FINDING_STANCES)[number];

export const PARTY_NAME_MAX = 200;
export const PARTY_ROLE_OTHER_MAX = 80;

/**
 * Party names are data that reach prompts: one line, no angle brackets or control characters, bounded length.
 * Used by the API on write and by the AI layer on read (defence in depth).
 */
export function cleanPartyName(raw: unknown, max = PARTY_NAME_MAX): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f<>`{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

const name = z.string().max(400).transform((s) => cleanPartyName(s));
const roleOther = z.string().max(200).transform((s) => cleanPartyName(s, PARTY_ROLE_OTHER_MAX));

/** The party fields as sent by the UI (role 'other' carries a free-text role). */
export const PartyInputSchema = z.object({
  name: name.default(''),
  role: z.enum(PARTY_ROLES).nullable().default(null),
  roleOther: roleOther.default(''),
});
export type PartyInput = z.infer<typeof PartyInputSchema>;

/** PUT /party/matter/:id — the matter's client party (blank name falls back to the matter's client name). */
export const PutMatterPartySchema = PartyInputSchema;
/** PUT /party/contract/:id — which party in the contract is ours. `dismiss` records "ask me later" without a party. */
export const PutContractPartySchema = PartyInputSchema.extend({ dismiss: z.boolean().optional() });
/** PUT /party/workspace — the workspace default (in-house: the company's legal entity name). */
export const PutWorkspacePartySchema = PartyInputSchema;

/** A party named in a contract, as detected at upload ("Northwind Ltd" defined as "Customer"). */
export interface DetectedParty { name: string; label: string }

export interface ActingForDTO {
  name: string;
  role: PartyRole | null;
  roleOther: string;
  source: PartySource;
}

export type PartyResourceKind = 'contract' | 'matter' | 'thread' | 'workspace';

export interface PartyContextDTO {
  kind: PartyResourceKind;
  id: string;
  /** The effective party for this resource (own, else inherited), or null: the AI answers neutrally. */
  actingFor: ActingForDTO | null;
  /** Set on this resource itself (contract / matter / workspace). */
  own: PartyInput | null;
  /** What applies without the resource's own setting (matter → workspace). */
  inherited: ActingForDTO | null;
  /** Contracts: parties detected in the document (options for the selector). */
  detectedParties: DetectedParty[];
  /** Contracts: a person confirmed the party (otherwise it was inherited or detected automatically). */
  confirmed: boolean;
  /** The "Who do you act for?" prompt was dismissed ("ask once"). */
  promptDismissed: boolean;
  canEdit: boolean;
  /** Matters: the matter's client name (the default party name). */
  clientName?: string;
  /** Threads: the contract / matter the thread is about (where to set the party when it is unknown). */
  contractId?: string | null;
  matterId?: string | null;
}

/** English role label (UI translates the role key itself). */
export function partyRoleLabel(role: PartyRole | null | undefined, roleOther?: string | null): string {
  if (!role) return '';
  if (role === 'other') return cleanPartyName(roleOther ?? '', PARTY_ROLE_OTHER_MAX);
  return role;
}

/** Normalised name for matching detected parties ("Northwind Ltd." ~ "northwind limited"). */
export function partyKey(s: string): string {
  return cleanPartyName(s).toLowerCase()
    .replace(/\b(the|ltd|limited|llc|llp|inc|incorporated|plc|gmbh|ag|sa|sas|srl|spa|bv|nv|corp|corporation|co|company)\b\.?/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
