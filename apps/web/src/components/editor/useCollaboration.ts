'use client';
/**
 * Connects a Yjs document to the Edura collaboration server (Hocuspocus). Each (re)connect fetches a fresh
 * short-lived ticket from the API, so the server re-checks access every time.
 */
import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { DocumentTicketDTO } from '@edura/shared';
import { api } from '@/lib/api';

export type CollabStatus = 'loading' | 'connecting' | 'connected' | 'disconnected' | 'denied' | 'error';

export interface Peer { clientId: number; name: string; color: string; self: boolean }

export interface Collaboration {
  ydoc: Y.Doc | null;
  provider: HocuspocusProvider | null;
  status: CollabStatus;
  synced: boolean;
  readOnly: boolean;
  user: DocumentTicketDTO['user'] | null;
  peers: Peer[];
  error: string | null;
  /** Asks the server to persist now (before a snapshot); resolves when stored or after a timeout. */
  flush(): Promise<void>;
}

export function useCollaboration(documentId: string, onMessage?: (msg: { type: string; [k: string]: unknown }) => void): Collaboration {
  const [state, setState] = useState<Omit<Collaboration, 'flush'>>({
    ydoc: null, provider: null, status: 'loading', synced: false, readOnly: true, user: null, peers: [], error: null,
  });
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const waiters = useRef(new Map<string, () => void>());
  const providerRef = useRef<HocuspocusProvider | null>(null);

  useEffect(() => {
    let cancelled = false;
    let provider: HocuspocusProvider | null = null;
    const ydoc = new Y.Doc({ gc: false });

    (async () => {
      let first: DocumentTicketDTO;
      try {
        first = await api.post<DocumentTicketDTO>(`/documents/${documentId}/ticket`);
      } catch (e) {
        if (!cancelled) setState((s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : 'Could not open the document' }));
        return;
      }
      if (cancelled) return;
      let pending: string | null = first.ticket;
      setState((s) => ({ ...s, ydoc, readOnly: first.readOnly, user: first.user, status: 'connecting' }));

      provider = new HocuspocusProvider({
        url: first.url,
        name: first.name,
        document: ydoc,
        token: async () => {
          if (pending) { const t = pending; pending = null; return t; }
          const fresh = await api.post<DocumentTicketDTO>(`/documents/${documentId}/ticket`);
          setState((s) => ({ ...s, readOnly: fresh.readOnly }));
          return fresh.ticket;
        },
        onStatus: ({ status }) => setState((s) => (s.status === 'denied' ? s : { ...s, status: status as CollabStatus })),
        onSynced: () => setState((s) => ({ ...s, synced: true })),
        onAuthenticationFailed: ({ reason }) => setState((s) => ({ ...s, status: 'denied', error: reason || 'Access denied' })),
        onStateless: ({ payload }) => {
          try {
            const msg = JSON.parse(payload) as { type: string; id?: string; readOnly?: boolean };
            if (msg.type === 'flushed' && msg.id) { waiters.current.get(msg.id)?.(); waiters.current.delete(msg.id); return; }
            if (msg.type === 'access' && typeof msg.readOnly === 'boolean') setState((s) => ({ ...s, readOnly: msg.readOnly! }));
            onMessageRef.current?.(msg);
          } catch { /* ignore */ }
        },
        onClose: ({ event }) => {
          if (event?.code === 4403) setState((s) => ({ ...s, status: 'denied', error: 'Your access to this document was removed' }));
          if (event?.code === 4404) setState((s) => ({ ...s, status: 'denied', error: 'This document was deleted' }));
        },
      });
      providerRef.current = provider;
      const awareness = provider.awareness!;
      const readPeers = () => {
        const peers: Peer[] = [];
        awareness.getStates().forEach((st, clientId) => {
          const u = (st as { user?: { name?: string; color?: string } }).user;
          if (u?.name) peers.push({ clientId, name: u.name, color: u.color ?? '#888', self: clientId === awareness.clientID });
        });
        setState((s) => ({ ...s, peers }));
      };
      awareness.on('change', readPeers);
      setState((s) => ({ ...s, provider }));
    })();

    return () => {
      cancelled = true;
      provider?.destroy();
      providerRef.current = null;
      ydoc.destroy();
    };
  }, [documentId]);

  const flush = async () => {
    const p = providerRef.current;
    if (!p || state.status !== 'connected') return;
    const id = Math.random().toString(36).slice(2);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { waiters.current.delete(id); resolve(); }, 4000);
      waiters.current.set(id, () => { clearTimeout(timer); resolve(); });
      p.sendStateless(JSON.stringify({ type: 'flush', id }));
    });
  };

  return { ...state, flush };
}

export function announce(provider: HocuspocusProvider | null, type: 'comments' | 'snapshots' | 'suggestions'): void {
  try { provider?.sendStateless(JSON.stringify({ type })); } catch { /* offline */ }
}
