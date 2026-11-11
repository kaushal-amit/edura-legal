/** Tiny observable store for the harness views (useSyncExternalStore). */
export class HarnessStore {
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  emit(): void {
    this.version++;
    for (const l of this.listeners) l();
  }
}

export interface HarnessLogEntry {
  id: number;
  at: string;
  kind: 'replace' | 'insert' | 'delete' | 'comment' | 'select' | 'tracking' | 'reply' | 'dialog' | 'file' | 'search-error';
  tracked?: boolean;
  deleted?: string;
  inserted?: string;
  detail?: string;
}
