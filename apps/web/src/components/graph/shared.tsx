'use client';
import {
  Book, Briefcase, Building2, FileSignature, FileText, Gavel, Landmark, Lightbulb, ScrollText, User, type LucideIcon,
} from 'lucide-react';
import { KG_NODE_KIND_LABELS, type GraphNodeDTO, type KgNodeKindValue, type PrecedentStatus } from '@edura/shared';

export const KIND_ICON: Record<KgNodeKindValue, LucideIcon> = {
  case: Gavel, act: Book, provision: ScrollText, court: Landmark, judge: User, entity: Building2,
  document: FileText, contract: FileSignature, matter: Briefcase, concept: Lightbulb,
};

/** Node colours for the SVG view (CSS variables, so dark mode follows). */
export const KIND_COLOR: Record<KgNodeKindValue, string> = {
  case: 'var(--accent)', act: 'var(--caution)', provision: 'var(--caution)', court: 'var(--fg-muted)', judge: 'var(--fg-muted)',
  entity: 'var(--positive)', document: 'var(--fg-subtle)', contract: 'var(--negative)', matter: 'var(--accent-hover)', concept: 'var(--fg-subtle)',
};

export function kindLabel(n: Pick<GraphNodeDTO, 'kind' | 'data'>): string {
  const sub = typeof n.data?.subtype === 'string' ? n.data.subtype : null;
  if (n.kind === 'concept' && sub === 'fact') return 'Fact';
  if (n.kind === 'concept' && sub === 'chronology') return 'Chronology';
  if (n.kind === 'document' && sub === 'research') return 'Research';
  return KG_NODE_KIND_LABELS[n.kind];
}

export const STATUS_TONE: Record<PrecedentStatus, string> = {
  red: 'bg-negative-soft text-negative',
  repealed: 'bg-negative-soft text-negative',
  amber: 'bg-caution-soft text-caution',
  amended: 'bg-caution-soft text-caution',
  green: 'bg-positive-soft text-positive',
  in_force: 'bg-surface-3 text-fg-muted',
  grey: 'bg-surface-3 text-fg-muted',
};

export const TREATMENT_TONE: Record<string, string> = {
  overruled: 'text-negative', criticized: 'text-caution', questioned: 'text-caution', limited: 'text-caution', distinguished: 'text-caution',
  followed: 'text-positive', cited: 'text-fg-muted', unknown: 'text-fg-subtle',
};

/** Where a node opens: graph page for graph-only nodes; the source / Edura page otherwise. */
export function externalHref(n: GraphNodeDTO): string | null {
  if (n.url) return n.url;
  const fileId = typeof n.data?.fileId === 'string' ? n.data.fileId : null;
  return fileId ? `/api/files/${fileId}/content` : null;
}

export const isExternal = (href: string) => /^https?:\/\//.test(href) || href.startsWith('/api/');
