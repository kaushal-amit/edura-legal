// Phase 5 — Knowledge graph: zod schemas and DTOs. Owned by the Knowledge graph agent (see docs/06-phase5-contracts.md).
import { z } from 'zod';

// ───────────────────────── Kinds ─────────────────────────

export const KG_NODE_KINDS = ['case', 'act', 'provision', 'court', 'judge', 'entity', 'document', 'contract', 'matter', 'concept'] as const;
export type KgNodeKindValue = (typeof KG_NODE_KINDS)[number];

export const KG_EDGE_KINDS = ['cites', 'treats', 'amends', 'repeals', 'implements', 'interprets', 'based_on', 'party_to', 'mentions', 'about', 'supersedes'] as const;
export type KgEdgeKindValue = (typeof KG_EDGE_KINDS)[number];

export const KG_EDGE_SOURCES = ['citator', 'eurlex', 'contract', 'chronology', 'research', 'manual'] as const;
export type KgEdgeSourceValue = (typeof KG_EDGE_SOURCES)[number];

export const KG_NODE_KIND_LABELS: Record<KgNodeKindValue, string> = {
  case: 'Case', act: 'Act', provision: 'Provision', court: 'Court', judge: 'Judge', entity: 'Entity',
  document: 'Document', contract: 'Contract', matter: 'Matter', concept: 'Concept',
};

/** Neighbour group headings: [outgoing label, incoming label] for each edge kind ("X amends Y" / "Y is amended by X"). */
export const KG_EDGE_LABELS: Record<KgEdgeKindValue, { out: string; in: string }> = {
  cites: { out: 'Cites', in: 'Cited by' },
  treats: { out: 'Treats (citing)', in: 'Treated by (citing cases)' },
  amends: { out: 'Amends', in: 'Amended by' },
  repeals: { out: 'Repeals', in: 'Repealed by' },
  implements: { out: 'Implements', in: 'Implemented by' },
  interprets: { out: 'Interprets', in: 'Interpreted by' },
  based_on: { out: 'Based on', in: 'Basis for' },
  party_to: { out: 'Party to', in: 'Parties' },
  mentions: { out: 'Mentions', in: 'Mentioned in' },
  about: { out: 'About', in: 'Related' },
  supersedes: { out: 'Supersedes', in: 'Superseded by' },
};

/** Short note shown with every AI-classified signal. */
export const GRAPH_AI_NOTE = 'AI-assessed from the quoted passage. Read the source before relying on it.';

// ───────────────────────── DTOs ─────────────────────────

/** What an edge rests on. Every field is optional; AI-classified edges also carry `reason` and `aiAssessed`. */
export interface GraphEvidence {
  passage?: string | null;
  /** Human name of the source ("CourtListener", "EUR-Lex (Cellar)", "Contract", "Research report"). */
  source?: string | null;
  date?: string | null;
  url?: string | null;
  /** The classifier's one-line reason (AI-assessed edges). */
  reason?: string | null;
  /** Provision the link concerns, e.g. "Article 46(1)". */
  location?: string | null;
  model?: string | null;
  aiAssessed?: boolean;
  note?: string | null;
}

export interface GraphNodeDTO {
  id: string;
  kind: KgNodeKindValue;
  externalKey: string;
  label: string;
  /** True for public-law nodes shared by every workspace. */
  public: boolean;
  /** Link to the source or the Edura page of the object (contract, matter, chronology, file, research run). */
  url: string | null;
  /** Small display facts (court, date, citation, CELEX, status…). */
  subtitle: string | null;
  date: string | null;
  data: Record<string, unknown>;
  updatedAt: string;
}

export interface GraphEdgeDTO {
  id: string;
  kind: KgEdgeKindValue;
  fromId: string;
  toId: string;
  treatment: string | null;
  weight: number;
  source: KgEdgeSourceValue;
  evidence: GraphEvidence;
  aiAssessed: boolean;
  public: boolean;
  /** Added by a user (can be removed); ingested links are rebuilt from their sources. */
  manual: boolean;
  createdAt: string;
}

export interface GraphNeighbour { edge: GraphEdgeDTO; node: GraphNodeDTO }

export interface GraphNeighbourGroup {
  kind: KgEdgeKindValue;
  direction: 'out' | 'in';
  label: string;
  items: GraphNeighbour[];
}

export interface GraphTimelineEvent {
  date: string | null;
  /** adopted | amended | repealed | interpreted | based_on | treated */
  type: string;
  label: string;
  node: GraphNodeDTO | null;
  edgeId: string | null;
  evidence: GraphEvidence;
  aiAssessed: boolean;
}

export type PrecedentStatus = 'red' | 'amber' | 'green' | 'grey' | 'repealed' | 'amended' | 'in_force';

export interface PrecedentFlagDTO {
  nodeId: string;
  kind: KgNodeKindValue;
  label: string;
  status: PrecedentStatus;
  /** Chip text: "Overruled", "Caution", "Followed", "Repealed", "Amended 3×", "In force". */
  title: string;
  reason: string;
  aiAssessed: boolean;
  evidence: (GraphEvidence & { label: string; nodeId: string | null })[];
  counts: Record<string, number>;
}

export interface GraphNodeDetailDTO {
  node: GraphNodeDTO;
  flag: PrecedentFlagDTO | null;
  groups: GraphNeighbourGroup[];
  timeline: GraphTimelineEvent[];
  /** Parent act of a provision, when known. */
  parent: GraphNodeDTO | null;
  /** Provisions of an act that have nodes. */
  provisions: GraphNodeDTO[];
  /** Neighbours were capped. */
  truncated: boolean;
}

export interface GraphStatsDTO {
  publicNodes: number;
  workspaceNodes: number;
  edges: number;
  byKind: Record<string, number>;
  lastIngestAt: string | null;
}

export interface GraphFlagsDTO {
  /** Keyed by the authority url (or title when there is no url). */
  flags: Record<string, PrecedentFlagDTO>;
}

// ───────────────────────── Requests ─────────────────────────

export const GraphSearchQuerySchema = z.object({
  q: z.string().max(200).optional().default(''),
  kind: z.enum(KG_NODE_KINDS).optional(),
  scope: z.enum(['all', 'public', 'workspace']).optional().default('all'),
  limit: z.coerce.number().int().min(1).max(100).optional().default(30),
});
export type GraphSearchQuery = z.infer<typeof GraphSearchQuerySchema>;

export const GraphFlagsRequestSchema = z.object({
  authorities: z.array(z.object({
    url: z.string().max(2000).optional().default(''),
    title: z.string().max(500).optional().default(''),
  })).max(60),
});
export type GraphFlagsRequest = z.infer<typeof GraphFlagsRequestSchema>;

export const GRAPH_INGEST_SOURCES = ['contract', 'chronology', 'matter', 'research', 'citecheck', 'celex', 'workspace'] as const;
export type GraphIngestSource = (typeof GRAPH_INGEST_SOURCES)[number];

export const GraphIngestRequestSchema = z.object({
  source: z.enum(GRAPH_INGEST_SOURCES),
  /** Resource id (CELEX number for 'celex'; ignored for 'workspace'). */
  id: z.string().max(100).optional().default(''),
});
export type GraphIngestRequest = z.infer<typeof GraphIngestRequestSchema>;

export const CreateGraphEdgeSchema = z.object({
  fromId: z.string().uuid(),
  toId: z.string().uuid(),
  kind: z.enum(KG_EDGE_KINDS),
  note: z.string().max(1000).optional().default(''),
});
export type CreateGraphEdge = z.infer<typeof CreateGraphEdgeSchema>;

export const UpdateGraphEdgeSchema = z.object({
  treatment: z.enum(['followed', 'distinguished', 'criticized', 'questioned', 'limited', 'overruled', 'cited', 'unknown']).optional(),
  note: z.string().max(1000).optional(),
});
export type UpdateGraphEdge = z.infer<typeof UpdateGraphEdgeSchema>;

// ───────────────────────── Authority keys (shared by ai, api and web) ─────────────────────────

const CELEX_RE = /^[0-9CE][0-9]{4}[A-Z]{1,2}[0-9]{1,4}(?:\([0-9]{1,2}\))?$/;

/** Normalise a CELEX number ("32016r0679" → "32016R0679"); null when it does not look like one. */
export function normalizeCelex(raw: string | null | undefined): string | null {
  const c = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  return CELEX_RE.test(c) ? c : null;
}

export interface AuthorityKey {
  kind: 'case' | 'act';
  externalKey: string;
  /** CELEX number (EUR-Lex authorities). */
  celex?: string;
  /** CourtListener cluster id. */
  clusterId?: string;
}

/**
 * The graph key of a cited public authority, from its url (and title as fallback):
 * - CourtListener `/opinion/<cluster>/…` → case `cl:cluster:<id>`
 * - EUR-Lex `…CELEX:<n>` (or a title "CELEX <n>") → act `celex:<n>`, or case for CJEU case law (sector 6)
 */
export function authorityKeyFor(url: string | null | undefined, title?: string | null): AuthorityKey | null {
  const u = String(url ?? '');
  const cl = /courtlistener\.com\/opinion\/(\d+)\//i.exec(u);
  if (cl) return { kind: 'case', externalKey: `cl:cluster:${cl[1]}`, clusterId: cl[1] };
  let celex: string | null = null;
  const m = /CELEX(?::|%3A)([0-9A-Z()]+)/i.exec(u);
  if (m) celex = normalizeCelex(decodeURIComponent(m[1]!));
  if (!celex) {
    const t = /\bCELEX\s+([0-9A-Z()]+)/i.exec(String(title ?? ''));
    if (t) celex = normalizeCelex(t[1]);
  }
  if (!celex) {
    const r = /publications\.europa\.eu\/resource\/celex\/([0-9A-Z()]+)/i.exec(u);
    if (r) celex = normalizeCelex(r[1]);
  }
  if (celex) return { kind: celex.startsWith('6') ? 'case' : 'act', externalKey: `celex:${celex}`, celex };
  return null;
}

/** EUR-Lex page of a CELEX number. */
export const eurlexUrl = (celex: string) => `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${encodeURIComponent(celex)}`;
