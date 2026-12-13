import { useCallback } from 'react';

import { clientComposition } from '@/platform/client-composition';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

export function usePreviewWindow() {
  const openPreview = useCallback(
    async (opts: { commandId: string; projectId: string; port: number; commandLabel: string }) => {
      const url = `http://localhost:${opts.port}`;
      if (clientComposition.platform.desktop) {
        const panel = useBrowserPanelStore.getState();
        if (!panel.open) {
          useBrowserPanelStore.setState({ open: true });
        }
        panel.setUrl(url);
        await panel.openBrowserSession(url);
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    [],
  );

  return {
    openPreview,
  };
}
