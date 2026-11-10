'use client';
import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MeDTO, ProjectDTO, SourceDTO, ThreadSummaryDTO, WorkspaceRole } from '@edura/shared';
import { api, ApiError } from './api';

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

/** Theme stored in localStorage `edura-theme` and applied to <html data-theme>. */
export function useTheme(): { theme: Theme; setTheme: (t: Theme) => void; toggle: () => void } {
  const [theme, setThemeState] = useState<Theme>('light');
  useEffect(() => {
    const current = document.documentElement.dataset.theme;
    setThemeState(current === 'dark' ? 'dark' : 'light');
  }, []);
  const setTheme = useCallback((t: Theme) => {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('edura-theme', t); } catch { /* storage unavailable */ }
    setThemeState(t);
  }, []);
  const toggle = useCallback(() => setTheme(theme === 'dark' ? 'light' : 'dark'), [theme, setTheme]);
  return { theme, setTheme, toggle };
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
  return 'Something went wrong';
}
