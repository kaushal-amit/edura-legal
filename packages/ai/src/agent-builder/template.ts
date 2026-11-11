import type { CitableItem } from '../citations.js';
import { MOCK_PREFIX } from '../llm/mock.js';

const DEFAULT_SECTIONS = ['Summary', 'Findings', 'Recommendations'];

/** Section headings of an output template (markdown `#` lines); a default outline when it has none. */
export function templateSections(template: string): { level: number; title: string }[] {
  const out: { level: number; title: string }[] = [];
  for (const line of template.split(/\r?\n/)) {
    const m = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (m) out.push({ level: m[1]!.length, title: m[2]! });
  }
  return out.length ? out : DEFAULT_SECTIONS.map((title) => ({ level: 2, title }));
}

function sentences(text: string): string[] {
  return text.replace(/\s+/g, ' ').split(/(?<=[.;!?])\s+(?=[A-Z0-9"(])/).map((s) => s.trim()).filter((s) => s.length > 20);
}

/** Sentences of a findings text that carry a citation marker (the claims), markers kept. */
export function citedSentences(text: string): string[] {
  return text.split(/\n+/).map((l) => l.replace(/^\s*[-*]\s*/, '').replace(/\*\*/g, '').trim())
    .filter((l) => /\[\[c:\d+\]\]/.test(l) && !/^\(mock\)/i.test(l));
}

function firstSentence(text: string, max = 260): string {
  const s = sentences(text)[0] ?? text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, '')}…` : s;
}

/**
 * Deterministic mock deliverable that follows the output template: each section gets cited findings,
 * taken from the per-document results (map) or from the gathered passages. Quotes are real text.
 */
export function mockTemplateReply(a: {
  name: string; task: string; template: string;
  perDoc: { fileName: string; text: string }[];
  citables: Pick<CitableItem, 'index' | 'label' | 'text'>[];
}): string {
  const sections = templateSections(a.template);
  const lines: string[] = [
    `# ${a.name}`, '',
    `${MOCK_PREFIX}Prepared by the deterministic mock model for: ${a.task.replace(/\s+/g, ' ').slice(0, 200)}.`, '',
  ];
  const docClaims = a.perDoc.map((d) => ({ name: d.fileName, claims: citedSentences(d.text) })).filter((d) => d.claims.length);
  const pool = a.citables.slice(0, 24);
  sections.forEach((s, i) => {
    lines.push(`${'#'.repeat(Math.max(2, s.level))} ${s.title}`, '');
    if (docClaims.length) {
      for (const d of docClaims) {
        const claim = d.claims[i % d.claims.length]!;
        lines.push(`- **${d.name}:** ${claim}`);
      }
    } else if (pool.length) {
      for (let k = 0; k < Math.min(3, pool.length); k++) {
        const p = pool[(i * 3 + k) % pool.length]!;
        lines.push(`- **${p.label}:** ${firstSentence(p.text)} [[c:${p.index}]]`);
      }
    } else {
      lines.push('- No material was found in the documents or sources in scope for this section.');
    }
    lines.push('');
  });
  return lines.join('\n').trim();
}
