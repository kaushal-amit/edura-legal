'use client';
import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MeDTO, ProjectDTO, SourceDTO, ThreadSummaryDTO, WorkspaceRole } from '@edura/shared';
import { api, ApiError } from './api';
import { genericErrorText } from '@/lib/generic-error';

/** Current user, workspace, role and settings (GET /auth/me). */
export function useMe() {
  return useQuery<MeDTO, ApiError>({
    queryKey: ['me'],
    queryFn: () => api.get<MeDTO>('/auth/me'),
    staleTime: 60_000,
    retry: false,
  });
}

export function isAdminRole(role: WorkspaceRole | undefined): boolean {
  return role === 'admin' || role === 'owner';
}

export function useThreads() {
  return useQuery({ queryKey: ['threads'], queryFn: () => api.get<ThreadSummaryDTO[]>('/threads') });
}

export function useSources(enabled = true) {
  return useQuery({ queryKey: ['sources'], queryFn: () => api.get<SourceDTO[]>('/sources'), staleTime: 5 * 60_000, enabled });
}

export function useProjects(enabled = true) {
  return useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled });
}

export type Theme = 'light' | 'dark';

/** Theme stored in localStorage `edura-theme` and applied to <html data-theme>. No stored value = follow the system. */
export type ThemePreference = Theme | 'system';
export function useTheme(): { theme: Theme; setTheme: (t: Theme) => void; toggle: () => void; preference: ThemePreference; setPreference: (p: ThemePreference) => void } {
  const [theme, setThemeState] = useState<Theme>('light');
  const [preference, setPreferenceState] = useState<ThemePreference>('system');
  useEffect(() => {
    const current = document.documentElement.dataset.theme;
    setThemeState(current === 'dark' ? 'dark' : 'light');
    try {
      const stored = localStorage.getItem('edura-theme');
      setPreferenceState(stored === 'light' || stored === 'dark' ? stored : 'system');
    } catch { /* storage unavailable */ }
  }, []);
  const setTheme = useCallback((t: Theme) => {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('edura-theme', t); } catch { /* storage unavailable */ }
    setThemeState(t);
    setPreferenceState(t);
  }, []);
  const setPreference = useCallback((p: ThemePreference) => {
    if (p !== 'system') { setTheme(p); return; }
    try { localStorage.removeItem('edura-theme'); } catch { /* storage unavailable */ }
    const t: Theme = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
    setThemeState(t);
    setPreferenceState('system');
  }, [setTheme]);
  const toggle = useCallback(() => setTheme(theme === 'dark' ? 'light' : 'dark'), [theme, setTheme]);
  return { theme, setTheme, toggle, preference, setPreference };
}

/** Boolean persisted in localStorage (UI conveniences such as the collapsed rail). */
export function useStoredFlag(key: string, initial = false): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) setValue(raw === '1');
    } catch { /* storage unavailable */ }
  }, [key]);
  const set = useCallback((v: boolean) => {
    setValue(v);
    try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* storage unavailable */ }
  }, [key]);
  return [value, set];
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return genericErrorText();
}
