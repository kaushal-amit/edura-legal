'use client';
// Phase 7 — G2/G3: workspace branding (logo, name, accent colour) and the dismissible notice banner.
// Mount: <AccentTheme /> and <WorkspaceNotice /> inside AppShell; <BrandMark /> in place of the "Edura" wordmark.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Info, OctagonAlert, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { ACCENT_COLOR_RE, type BrandingDTO, type NoticeDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

export const BRANDING_KEY = ['branding'] as const;
export const NOTICE_KEY = ['notice'] as const;

export function useBranding() {
  return useQuery<BrandingDTO, ApiError>({ queryKey: BRANDING_KEY, queryFn: () => api.get<BrandingDTO>('/branding'), staleTime: 5 * 60_000, retry: false });
}

// ── colour helpers (accent override) ──
type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (c: Rgb) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const luminance = ([r, g, b]: Rgb) => {
  const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

/** CSS that overrides the accent tokens for light and dark themes. Pure, so it can be tested. */
export function accentCss(hex: string): string | null {
  if (!ACCENT_COLOR_RE.test(hex)) return null;
  const base = toRgb(hex);
  const fgFor = (c: Rgb) => (luminance(c) > 0.4 ? '#0b1215' : '#ffffff');
  const light = base;
  const dark = mix(base, WHITE, 0.35);
  return [
    `:root{--accent:${toHex(light)};--accent-hover:${toHex(mix(light, BLACK, 0.12))};--accent-fg:${fgFor(light)};--accent-soft:${toHex(mix(light, WHITE, 0.9))}}`,
    `:root[data-theme="dark"]{--accent:${toHex(dark)};--accent-hover:${toHex(mix(dark, WHITE, 0.2))};--accent-fg:${fgFor(dark)};--accent-soft:${toHex(mix(base, [11, 15, 20], 0.78))}}`,
  ].join('\n');
}

/** Applies the workspace accent colour (a style element, removed again when the colour is cleared). */
export function AccentTheme() {
  const branding = useBranding();
  const accent = branding.data?.accentColor ?? '';
  React.useEffect(() => {
    const css = accentCss(accent);
    const id = 'edura-workspace-accent';
    let el = document.getElementById(id) as HTMLStyleElement | null;
    if (!css) { el?.remove(); return; }
    if (!el) { el = document.createElement('style'); el.id = id; document.head.appendChild(el); }
    el.textContent = css;
  }, [accent]);
  return null;
}

/** The workspace logo and display name, or the product wordmark when none is set. */
export function BrandMark({ className, fallback = 'Edura' }: { className?: string; fallback?: string }) {
  const branding = useBranding();
  const b = branding.data;
  const name = b?.displayName || fallback;
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      {b?.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={b.logoUrl} alt="" className="h-6 w-auto max-w-[96px] rounded-sm object-contain" />
      )}
      <span className="truncate">{name}</span>
    </span>
  );
}

const LEVEL_STYLE = {
  info: { cls: 'border-border bg-accent-soft text-fg', icon: Info },
  warning: { cls: 'border-border bg-caution-soft text-caution', icon: AlertTriangle },
  critical: { cls: 'border-border bg-negative/10 text-negative', icon: OctagonAlert },
} as const;

/** The workspace banner. Each member can dismiss it; a changed notice shows again. */
export function WorkspaceNotice() {
  const tr = useTranslations('adminP7');
  const qc = useQueryClient();
  const notice = useQuery<NoticeDTO, ApiError>({ queryKey: NOTICE_KEY, queryFn: () => api.get<NoticeDTO>('/notice'), staleTime: 60_000, refetchInterval: 5 * 60_000, retry: false });
  const dismiss = useMutation({
    mutationFn: () => api.post<NoticeDTO>('/notice/dismiss'),
    onMutate: () => { qc.setQueryData<NoticeDTO>(NOTICE_KEY, (n) => (n ? { ...n, dismissed: true } : n)); },
  });
  const n = notice.data;
  if (!n || !n.active || n.dismissed) return null;
  const style = LEVEL_STYLE[n.level];
  return (
    <div role="status" className={cn('flex shrink-0 items-start gap-2 border-b px-4 py-2 text-[13px]', style.cls)}>
      <style.icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 whitespace-pre-line break-words">{n.text}</p>
      <button type="button" onClick={() => dismiss.mutate()} aria-label={tr('notice.dismiss')} className="-mr-1 shrink-0 rounded p-1 opacity-70 hover:opacity-100">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
