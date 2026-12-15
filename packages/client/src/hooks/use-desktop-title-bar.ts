import { useTheme } from 'next-themes';
import { useEffect } from 'react';

import { createClientLogger } from '@/lib/client-logger';
import { clientComposition } from '@/platform/client-composition';

const log = createClientLogger('desktop-title-bar');

/**
 * In the desktop app the window has no system title bar: its controls
 * (−, □, ×) are drawn over the page's top strip (`body::before` in
 * `globals.css`). This paints them in the strip's theme colors whenever the
 * theme changes. A browser, or a desktop build that does not offer it, does
 * nothing.
 */
export function useDesktopTitleBar(): void {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const titleBar = clientComposition.platform.desktop?.titleBar;
    if (!titleBar) return;
    // The theme class lands on <html> in the same commit; read after it paints.
    const frame = requestAnimationFrame(() => {
      const strip = getComputedStyle(document.body, '::before');
      const color = strip.backgroundColor;
      const symbolColor = getComputedStyle(document.body).color;
      if (!color || !symbolColor) return;
      titleBar.setColors({ color, symbolColor }).catch((error) => {
        log.warn('Could not paint the window controls', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);
}
