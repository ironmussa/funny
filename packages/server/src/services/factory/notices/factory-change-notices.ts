/**
 * Factory change notices (openspec factory-change-events, D1). A synchronous,
 * in-process pub/sub so every factory writer can emit a notice after a write
 * that changed rows, and the relay can coalesce and forward them. The module
 * imports nothing: writers depend on it, never the other way around.
 */

/** The kinds the browser client maps to query keys. */
export type FactoryChangeKind = 'run' | 'gate' | 'finding' | 'approval' | 'settings';

export interface FactoryChangeNotice {
  factoryId: string;
  runId?: string | undefined;
  kind: FactoryChangeKind;
}

export type FactoryChangeListener = (notice: FactoryChangeNotice) => void;

const listeners = new Set<FactoryChangeListener>();

/**
 * Emit a change notice. Synchronous and never throws: a listener failure is
 * caught so the writer's caller never sees it.
 */
export function noticeFactoryChange(notice: FactoryChangeNotice): void {
  for (const listener of listeners) {
    try {
      listener(notice);
    } catch {
      // A listener must not break the writer.
    }
  }
}

/** Subscribe to change notices; returns an unsubscribe function. */
export function onFactoryChange(listener: FactoryChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Remove all listeners (tests only). */
export function clearFactoryChangeListeners(): void {
  listeners.clear();
}
