import { ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { WithTooltip } from '@/components/ui/tooltip';
import {
  BROWSER_ZOOM_STEP,
  MAX_BROWSER_ZOOM,
  MIN_BROWSER_ZOOM,
  useBrowserZoomStore,
} from '@/stores/browser-zoom-store';

/** Zoom out, the current zoom (a click fits the page again) and zoom in, for a streamed page. */
export function BrowserZoomControls() {
  const { t } = useTranslation();
  const zoom = useBrowserZoomStore((s) => s.zoom);
  const zoomBy = useBrowserZoomStore((s) => s.zoomBy);
  const resetZoom = useBrowserZoomStore((s) => s.resetZoom);
  const zoomOut = t('browserZoom.out', 'Zoom out (Ctrl + scroll)');
  const zoomIn = t('browserZoom.in', 'Zoom in (Ctrl + scroll)');
  const fit = t('browserZoom.fit', 'Fit the page in the panel');
  return (
    <div role="group" aria-label={t('browserZoom.label', 'Zoom')} className="flex items-center">
      <WithTooltip label={zoomOut}>
        <Button
          variant="muted"
          size="icon-sm"
          aria-label={zoomOut}
          disabled={zoom <= MIN_BROWSER_ZOOM}
          onClick={() => zoomBy(1 / BROWSER_ZOOM_STEP)}
          data-testid="browser-panel-zoom-out"
        >
          <ZoomOut className="icon-base" />
        </Button>
      </WithTooltip>
      <WithTooltip label={fit}>
        <Button
          variant="muted"
          size="xs"
          className="min-w-12"
          onClick={resetZoom}
          data-testid="browser-panel-zoom-reset"
        >
          <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
        </Button>
      </WithTooltip>
      <WithTooltip label={zoomIn}>
        <Button
          variant="muted"
          size="icon-sm"
          aria-label={zoomIn}
          disabled={zoom >= MAX_BROWSER_ZOOM}
          onClick={() => zoomBy(BROWSER_ZOOM_STEP)}
          data-testid="browser-panel-zoom-in"
        >
          <ZoomIn className="icon-base" />
        </Button>
      </WithTooltip>
    </div>
  );
}
