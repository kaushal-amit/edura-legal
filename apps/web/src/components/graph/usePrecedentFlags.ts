'use client';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { authorityKeyFor, type Citation, type GraphFlagsDTO, type PrecedentFlagDTO } from '@edura/shared';

const EMPTY: Record<string, PrecedentFlagDTO> = {};

/** The cited authorities (CourtListener cases, EUR-Lex acts and judgments) among a message's citations. */
export function citedAuthorities(citations: Citation[]): { url: string; title: string }[] {
  const out: { url: string; title: string }[] = [];
  for (const c of citations) {
    const t = c.target;
    if (t.kind !== 'source' || !authorityKeyFor(t.url, t.title)) continue;
    const url = t.url;
    if (!out.some((x) => x.url === url)) out.push({ url, title: t.title });
  }
  return out.slice(0, 60);
}

/**
 * Precedent flags (keyed by url) for the cited authorities. Only asks the API when there is at least one
 * case or act; failures (e.g. a guest session) simply mean no flags. Uses fetch directly so a 401 never
 * redirects the page (this also runs inside the Office add-in).
 */
export function usePrecedentFlags(citations: Citation[]): Record<string, PrecedentFlagDTO> {
  const authorities = useMemo(() => citedAuthorities(citations), [citations]);
  const key = authorities.map((a) => a.url).sort().join('|');
  const q = useQuery({
    queryKey: ['graph-flags', key],
    enabled: authorities.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const res = await fetch('/api/graph/flags', {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ authorities }),
      });
      if (!res.ok) return { flags: {} } as GraphFlagsDTO;
      return (await res.json()) as GraphFlagsDTO;
    },
  });
  return q.data?.flags ?? EMPTY;
}
