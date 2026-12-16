import { clientComposition } from '@/platform/client-composition';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

/**
 * The embedded tab this desktop app shows natively for the panel's session, or
 * null when the session streams (headless, or embedded in another app).
 */
export function useNativeEmbeddedTarget() {
  const sessionHost = useBrowserPanelStore((s) => s.sessionHost);
  const sessionDesktopInstanceId = useBrowserPanelStore((s) => s.sessionDesktopInstanceId);
  const sessionTargetId = useBrowserPanelStore((s) => s.sessionTargetId);
  const tool = useBrowserPanelStore((s) => s.tool);
  const inspectActive = useBrowserPanelStore((s) => s.inspectActive);
  const showTestIds = useBrowserPanelStore((s) => s.showTestIds);
  const desktop = clientComposition.platform.desktop;
  if (
    !desktop ||
    sessionHost !== 'embedded' ||
    !sessionTargetId ||
    sessionDesktopInstanceId !== desktop.instanceId
  ) {
    return null;
  }
  return {
    desktop,
    targetId: sessionTargetId,
    toolsCovering: tool !== 'browse' || inspectActive || showTestIds,
  };
}
