'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { GraphNeighbourGroup, GraphNodeDTO } from '@edura/shared';
import { KIND_COLOR, treatmentText, useKindLabel, useParts } from './shared';

const W = 720;
const H = 440;
const CX = W / 2;
const CY = H / 2;
const MAX = 36;

const TREATMENT_STROKE: Record<string, string> = {
  overruled: 'var(--negative)', criticized: 'var(--caution)', questioned: 'var(--caution)', limited: 'var(--caution)', distinguished: 'var(--caution)',
  followed: 'var(--positive)',
};
const KIND_STROKE: Record<string, string> = { repeals: 'var(--negative)', amends: 'var(--caution)', interprets: 'var(--accent)' };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface Placed { node: GraphNodeDTO; x: number; y: number; group: GraphNeighbourGroup; treatment: string | null; anchor: 'start' | 'end' | 'middle' }

/**
 * Radial neighbourhood view (plain SVG, no layout library): the node in the centre, its neighbours on a
 * ring, one sector per edge group, arrows showing direction. Click a neighbour to open it.
 */
export function NeighbourhoodSvg({ node, groups }: { node: GraphNodeDTO; groups: GraphNeighbourGroup[] }) {
  const router = useRouter();
  const t = useParts();
  const kindLabel = useKindLabel();
  const edgeLabel = (g: GraphNeighbourGroup) => t(`edge.${g.kind}.${g.direction}`);
  const [hover, setHover] = useState<string | null>(null);
  const placed = useMemo<Placed[]>(() => {
    // Share the slots between groups in proportion to their size (at least one each).
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    const budget = Math.min(MAX, total);
    const slots = groups.map((g) => Math.max(1, Math.round((g.items.length / Math.max(1, total)) * budget)));
    const used = slots.reduce((a, b) => a + b, 0);
    const out: Placed[] = [];
    let i = 0;
    groups.forEach((g, gi) => {
      g.items.slice(0, slots[gi]).forEach((it) => {
        const angle = (i / Math.max(1, used)) * Math.PI * 2 - Math.PI / 2;
        const ring = used > 18 && i % 2 ? 150 : 185;
        const x = CX + Math.cos(angle) * ring * 1.45;
        const y = CY + Math.sin(angle) * ring * 0.95;
        const anchor = Math.abs(Math.cos(angle)) < 0.2 ? 'middle' : Math.cos(angle) > 0 ? 'start' : 'end';
        out.push({ node: it.node, x, y, group: g, treatment: it.edge.treatment, anchor });
        i++;
      });
    });
    return out;
  }, [groups]);
  const hidden = groups.reduce((n, g) => n + g.items.length, 0) - placed.length;

  if (!placed.length) return null;
  return (
    <figure className="space-y-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={t('neighbourhoodAria', { label: node.label, count: placed.length })}>
        <defs>
          <marker id="kg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--border-strong)" />
          </marker>
        </defs>
        {placed.map((p) => {
          const stroke = (p.treatment && TREATMENT_STROKE[p.treatment]) || KIND_STROKE[p.group.kind] || 'var(--border-strong)';
          const out = p.group.direction === 'out';
          // Stop short of the circles so the arrow heads stay visible.
          const dx = p.x - CX; const dy = p.y - CY; const len = Math.hypot(dx, dy) || 1;
          const [x1, y1, x2, y2] = out
            ? [CX + (dx / len) * 22, CY + (dy / len) * 22, p.x - (dx / len) * 10, p.y - (dy / len) * 10]
            : [p.x - (dx / len) * 10, p.y - (dy / len) * 10, CX + (dx / len) * 22, CY + (dy / len) * 22];
          return (
            <line key={`l-${p.group.kind}-${p.group.direction}-${p.node.id}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke={stroke}
              strokeWidth={hover === p.node.id ? 2.5 : 1.2} opacity={hover && hover !== p.node.id ? 0.35 : 0.9} markerEnd="url(#kg-arrow)" />
          );
        })}
        <circle cx={CX} cy={CY} r={20} fill={KIND_COLOR[node.kind]} stroke="var(--surface)" strokeWidth={3} />
        <text x={CX} y={CY + 36} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--fg)">{clip(node.label, 48)}</text>
        {placed.map((p) => (
          <a
            key={`n-${p.group.kind}-${p.group.direction}-${p.node.id}`}
            href={`/graph/${p.node.id}`}
            onClick={(e) => { e.preventDefault(); router.push(`/graph/${p.node.id}`); }}
            onMouseEnter={() => setHover(p.node.id)} onMouseLeave={() => setHover(null)}
            onFocus={() => setHover(p.node.id)} onBlur={() => setHover(null)}
            aria-label={`${edgeLabel(p.group)}: ${p.node.label} (${kindLabel(p.node)})`}
            className="cursor-pointer focus:outline-none"
          >
            <title>{`${edgeLabel(p.group)}${p.treatment ? ` (${treatmentText(t, p.treatment)})` : ''}: ${p.node.label}`}</title>
            <circle cx={p.x} cy={p.y} r={hover === p.node.id ? 9 : 7} fill={KIND_COLOR[p.node.kind]} stroke="var(--surface)" strokeWidth={2} />
            <text
              x={p.x + (p.anchor === 'start' ? 11 : p.anchor === 'end' ? -11 : 0)} y={p.y + (p.anchor === 'middle' ? (p.y < CY ? -12 : 20) : 4)}
              textAnchor={p.anchor} fontSize={10.5} fill={hover === p.node.id ? 'var(--fg)' : 'var(--fg-muted)'}
              fontWeight={hover === p.node.id ? 600 : 400}
            >
              {clip(p.node.label, 34)}
            </text>
          </a>
        ))}
      </svg>
      <figcaption className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-fg-subtle">
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-positive" />{t('legendFollowed')}</span>
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-caution" />{t('legendCaution')}</span>
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-negative" />{t('legendOverruled')}</span>
        {hidden > 0 && <span>{t('moreBelow', { count: hidden })}</span>}
      </figcaption>
    </figure>
  );
}
