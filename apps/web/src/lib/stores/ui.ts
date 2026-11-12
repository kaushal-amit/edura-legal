'use client';
/**
 * App-wide UI state (Phase 10), in one zustand store. Server data stays in TanStack Query; this holds only
 * client UI state shared across components: the sidebar rail, closed nav groups, the mobile nav sheet and the
 * command palette. Choices a person makes (rail collapsed, closed groups) persist in localStorage.
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { NavGroupId } from '@/components/shell/nav-config';

interface UiState {
  /** Desktop (≥1280px): the person collapsed the sidebar to the icon rail. */
  railCollapsed: boolean;
  /** Tablet (768–1279px): the rail is the default; this opens the full sidebar until the next navigation. */
  tabletExpanded: boolean;
  closedGroups: NavGroupId[];
  mobileNavOpen: boolean;
  commandOpen: boolean;
  setRailCollapsed: (v: boolean) => void;
  setTabletExpanded: (v: boolean) => void;
  toggleGroup: (id: NavGroupId) => void;
  setMobileNavOpen: (v: boolean) => void;
  setCommandOpen: (v: boolean) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      railCollapsed: false,
      tabletExpanded: false,
      closedGroups: [],
      mobileNavOpen: false,
      commandOpen: false,
      setRailCollapsed: (railCollapsed) => set({ railCollapsed }),
      setTabletExpanded: (tabletExpanded) => set({ tabletExpanded }),
      toggleGroup: (id) => set((s) => ({ closedGroups: s.closedGroups.includes(id) ? s.closedGroups.filter((g) => g !== id) : [...s.closedGroups, id] })),
      setMobileNavOpen: (mobileNavOpen) => set({ mobileNavOpen }),
      setCommandOpen: (commandOpen) => set({ commandOpen }),
    }),
    {
      name: 'edura-ui',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ railCollapsed: s.railCollapsed, closedGroups: s.closedGroups }),
      // Carry over the pre-store keys once, so people keep their sidebar choices.
      migrate: (persisted) => persisted as UiState,
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        try {
          const legacyRail = localStorage.getItem('edura-rail-collapsed');
          const legacyGroups = localStorage.getItem('edura-nav-groups');
          if (legacyRail !== null) { state.setRailCollapsed(legacyRail === '1' || legacyRail === 'true'); localStorage.removeItem('edura-rail-collapsed'); }
          if (legacyGroups) {
            const ids = JSON.parse(legacyGroups) as NavGroupId[];
            for (const id of ids) if (!state.closedGroups.includes(id)) state.toggleGroup(id);
            localStorage.removeItem('edura-nav-groups');
          }
        } catch { /* storage unavailable or corrupt */ }
      },
      skipHydration: true,
    },
  ),
);

/** Rehydrates the persisted UI state once on the client (after the first render, so SSR markup matches). */
export function useUiStoreHydration(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    void Promise.resolve(useUiStore.persist.rehydrate()).then(() => setHydrated(true));
  }, []);
  return hydrated;
}

/** True when the viewport matches the media query (false during SSR and the first client render). */
export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** Tablet range, where the sidebar shows as the icon rail by default. */
export const TABLET_QUERY = '(min-width: 768px) and (max-width: 1279.98px)';
