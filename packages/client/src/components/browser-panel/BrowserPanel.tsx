import { useBrowserPanelStore } from '@/stores/browser-panel-store';

import { AnnotationList } from './AnnotationList';
import { BrowserUrlBar } from './BrowserUrlBar';
import { BrowserViewport } from './BrowserViewport';
import { BrowserPanelFooter } from './SendDialog';
import { ToolToolbar } from './ToolToolbar';

/**
 * Browser annotator side panel. Mounted at the app shell as a sibling of
 * `SidebarInset` (see `App.tsx`). Returns null when the panel is closed.
 *
 * Layout (top → bottom):
 *   1. URL bar          (BrowserUrlBar)
 *   2. Tool toolbar     (Browse / Pin / Region / Draw)
 *   3. Viewport         (iframe + transparent React overlay)
 *   4. Annotation list  (AnnotationList), once there is an annotation
 *   5. Footer           (Send button + selector), with the list
 */
export function BrowserPanel() {
  const canAnnotate = useBrowserPanelStore(
    (s) =>
      !!s.sessionId &&
      s.sessionStatus === 'ready' &&
      (!s.sessionThreadId || s.controller === 'user'),
  );
  const open = useBrowserPanelStore((s) => s.open);
  const marking = useBrowserPanelStore((s) => s.tool !== 'browse');
  const hasAnnotations = useBrowserPanelStore((s) => s.annotations.length > 0);

  if (!open) return null;

  return (
    <div
      data-testid="browser-panel"
      className="bg-background flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <section className="border-border shrink-0 border-b" data-section="url-bar">
        <BrowserUrlBar />
      </section>

      {canAnnotate && (
        <section className="border-border shrink-0 border-b" data-section="toolbar">
          <ToolToolbar />
        </section>
      )}

      <section className="relative min-h-0 flex-1 overflow-hidden" data-section="viewport">
        <BrowserViewport />
      </section>

      {/* While a tool is picked, the room of one row and the footer is kept free: the first
          annotation would otherwise move the page between one mark and the next. */}
      {canAnnotate && marking && !hasAnnotations && (
        <div
          data-testid="browser-panel-annotation-room"
          className="h-[calc(4.5rem+2px)] shrink-0"
        />
      )}

      {canAnnotate && hasAnnotations && (
        <>
          <section className="border-border max-h-48 shrink-0 border-t" data-section="annotations">
            <AnnotationList />
          </section>

          <section
            className="border-border flex shrink-0 items-center justify-end gap-2 border-t px-3 py-1.5"
            data-section="footer"
          >
            <BrowserPanelFooter />
          </section>
        </>
      )}
    </div>
  );
}
