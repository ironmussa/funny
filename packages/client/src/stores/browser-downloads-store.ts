import type { WSBrowserSessionDownloadData } from '@funny/shared';
import { create } from 'zustand';

/** Downloads one session keeps (as the runner does). */
const MAX_DOWNLOADS = 50;

/**
 * The downloads of each browser session, newest first (openspec
 * `browser-downloads`), from the runner's `browser-session:download` events.
 * The files stay on the runner; the panel saves a completed one by id.
 */
interface BrowserDownloadsState {
  bySession: Record<string, WSBrowserSessionDownloadData[]>;
  apply: (download: WSBrowserSessionDownloadData) => void;
  clearSession: (sessionId: string) => void;
}

export const useBrowserDownloadsStore = create<BrowserDownloadsState>()((set) => ({
  bySession: {},
  apply: (download) =>
    set((state) => {
      const current = state.bySession[download.sessionId] ?? [];
      const others = current.filter((d) => d.id !== download.id);
      const next = [download, ...others]
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, MAX_DOWNLOADS);
      return { bySession: { ...state.bySession, [download.sessionId]: next } };
    }),
  clearSession: (sessionId) =>
    set((state) => {
      if (!state.bySession[sessionId]) return state;
      const { [sessionId]: _gone, ...rest } = state.bySession;
      return { bySession: rest };
    }),
}));

const NO_DOWNLOADS: WSBrowserSessionDownloadData[] = [];

/** A session's downloads, newest first (a stable empty list when it has none). */
export function useSessionDownloads(sessionId: string | null): WSBrowserSessionDownloadData[] {
  return useBrowserDownloadsStore(
    (s) => (sessionId ? s.bySession[sessionId] : undefined) ?? NO_DOWNLOADS,
  );
}
