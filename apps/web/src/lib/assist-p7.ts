'use client';
import { useQuery } from '@tanstack/react-query';
import type {
  AssistConfigDTO, AssistFeatureKey, SourceFilterDTO, ThreadDraftDTO, WritingStyleDTO,
} from '@edura/shared';
import { api } from '@/lib/api';

/**
 * Phase 7 — A: Assist config (models, notice, feature flags). Feature flags come from the API, which asks
 * agent G's `featureEnabled` helper, so a disabled feature hides itself here.
 */
export function useAssistConfig(enabled = true) {
  return useQuery({
    queryKey: ['assist-p7', 'config'],
    queryFn: () => api.get<AssistConfigDTO>('/assist-p7/config'),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** Is an Assist feature on? While the config loads (or if the route is not registered yet) features stay hidden. */
export function useAssistFeature(key: AssistFeatureKey): boolean {
  const cfg = useAssistConfig();
  return Boolean(cfg.data?.features[key]);
}

export function useWritingStyles(enabled = true) {
  return useQuery({ queryKey: ['writing-styles'], queryFn: () => api.get<WritingStyleDTO[]>('/writing-styles'), enabled });
}

export function useSourceFilters(enabled = true) {
  return useQuery({ queryKey: ['source-filters'], queryFn: () => api.get<SourceFilterDTO[]>('/source-filters'), enabled });
}

export function useThreadDrafts(threadId: string, enabled = true) {
  return useQuery({ queryKey: ['thread-drafts', threadId], queryFn: () => api.get<ThreadDraftDTO[]>(`/threads/${threadId}/drafts`), enabled });
}

/** Session flag: the web-search confidentiality notice is shown once per browser session. */
const WEB_NOTICE_KEY = 'edura:web-notice-seen';
export function webNoticeSeen(): boolean {
  try { return sessionStorage.getItem(WEB_NOTICE_KEY) === '1'; } catch { return false; }
}
export function markWebNoticeSeen(): void {
  try { sessionStorage.setItem(WEB_NOTICE_KEY, '1'); } catch { /* storage blocked */ }
}

/** Download a binary response (e.g. a .docx) as a Blob. */
export async function fetchBlob(path: string): Promise<Blob> {
  const res = await fetch(api.url(path), { credentials: 'include' });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  return res.blob();
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
