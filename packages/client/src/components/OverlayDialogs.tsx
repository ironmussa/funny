import { lazy, Suspense } from 'react';

import { MissingProjectDirectoryDialog } from '@/components/MissingProjectDirectoryDialog';
import { PipelineApprovalDialog } from '@/components/PipelineApprovalDialog';
import { Toaster } from '@/components/ui/toast';
import { WorkflowErrorModal } from '@/components/WorkflowErrorModal';
import { TOAST_DURATION } from '@/lib/utils';
import {
  preloadCommandPalette,
  preloadFileSearchDialog,
  preloadTextSearchDialog,
  preloadThreadSearchDialog,
  scheduleShortcutTargetPreloads,
} from '@/platform/shortcut-target-preloads';
import { useGitHubItemViewerStore } from '@/stores/github-item-viewer-store';
import { useInternalEditorStore } from '@/stores/internal-editor-store';
import { useMediaPreviewStore } from '@/stores/media-preview-store';
import { useUIStore } from '@/stores/ui-store';

// Keep global overlays out of startup. Starting these imports at module-eval
// time made an ordinary thread reload fetch hundreds of modules that cannot be
// used until the user opens a dialog, competing with the sidebar and chat.
const CommandPalette = lazy(preloadCommandPalette);
const FileSearchDialog = lazy(preloadFileSearchDialog);
const TextSearchDialog = lazy(preloadTextSearchDialog);
const ThreadSearchDialog = lazy(preloadThreadSearchDialog);
const CircuitBreakerDialog = lazy(() =>
  import('@/components/CircuitBreakerDialog').then((m) => ({ default: m.CircuitBreakerDialog })),
);
// The heavy chunk is `monaco-editor` itself, pulled in statically by
// MonacoCodeView — which MonacoEditorDialog only loads via a nested lazy()
// boundary. So prefetching the dialog alone wouldn't warm Monaco; we prefetch
// BOTH so the first file-open paints already-themed and highlighted (no
// download gap → no white flash / late syntax colors).
const monacoEditorImport = () => {
  void import('@/components/MonacoCodeView');
  return import('@/components/MonacoEditorDialog').then((m) => ({ default: m.MonacoEditorDialog }));
};
const MonacoEditorDialog = lazy(monacoEditorImport);
const GitHubItemViewer = lazy(() =>
  import('@/components/GitHubItemViewer').then((m) => ({ default: m.GitHubItemViewer })),
);
const SettingsDialog = lazy(() =>
  import('@/components/settings/SettingsDialog').then((m) => ({ default: m.SettingsDialog })),
);
const MediaPreviewDialog = lazy(() =>
  import('@/components/MediaPreviewDialog').then((m) => ({ default: m.MediaPreviewDialog })),
);

scheduleShortcutTargetPreloads();

/**
 * Stack of global, lazy-loaded overlays rendered once at the root of App.tsx
 * (inside ThreadProvider, so dialogs that read thread context still work):
 * Toaster, workflow error modal, pipeline approval, circuit breaker, command
 * palette, file/text/thread search, settings, the internal Monaco editor, and media preview.
 */
export function OverlayDialogs() {
  const commandPaletteOpen = useUIStore((s) => s.commandPaletteOpen);
  const setCommandPaletteOpen = useUIStore((s) => s.setCommandPaletteOpen);
  const fileSearchOpen = useUIStore((s) => s.fileSearchOpen);
  const setFileSearchOpen = useUIStore((s) => s.setFileSearchOpen);
  const textSearchOpen = useUIStore((s) => s.textSearchOpen);
  const setTextSearchOpen = useUIStore((s) => s.setTextSearchOpen);
  const threadSearchOpen = useUIStore((s) => s.threadSearchOpen);
  const setThreadSearchOpen = useUIStore((s) => s.setThreadSearchOpen);
  const internalEditorOpen = useInternalEditorStore((s) => s.isOpen);
  const internalEditorFilePath = useInternalEditorStore((s) => s.filePath);
  const internalEditorContent = useInternalEditorStore((s) => s.initialContent);
  const internalEditorLine = useInternalEditorStore((s) => s.initialLine);
  const mediaPreviewOpen = useMediaPreviewStore((s) => s.isOpen);
  const mediaPreviewPath = useMediaPreviewStore((s) => s.filePath);
  const githubItemOpen = useGitHubItemViewerStore((s) => s.target !== null);

  return (
    <>
      <Toaster position="bottom-right" duration={TOAST_DURATION} />
      <WorkflowErrorModal />
      <MissingProjectDirectoryDialog />
      <Suspense>
        <PipelineApprovalDialog />
      </Suspense>
      <Suspense>
        <CircuitBreakerDialog />
      </Suspense>
      <Suspense>
        {commandPaletteOpen && (
          <CommandPalette open={commandPaletteOpen} onOpenChange={setCommandPaletteOpen} />
        )}
      </Suspense>
      <Suspense>
        {fileSearchOpen && (
          <FileSearchDialog open={fileSearchOpen} onOpenChange={setFileSearchOpen} />
        )}
      </Suspense>
      <Suspense>
        {textSearchOpen && (
          <TextSearchDialog open={textSearchOpen} onOpenChange={setTextSearchOpen} />
        )}
      </Suspense>
      <SettingsOverlay />
      <Suspense>
        {threadSearchOpen && (
          <ThreadSearchDialog open={threadSearchOpen} onOpenChange={setThreadSearchOpen} />
        )}
      </Suspense>

      {/* Internal Monaco Editor Dialog (global, lazy-loaded) */}
      <Suspense>
        {internalEditorOpen && (
          <MonacoEditorDialog
            open={internalEditorOpen}
            onOpenChange={(open) => {
              if (!open) useInternalEditorStore.getState().closeEditor();
            }}
            filePath={internalEditorFilePath || ''}
            initialContent={internalEditorContent}
            initialLine={internalEditorLine}
          />
        )}
      </Suspense>

      {/* Pull request / issue view a PR or issue chip opened (global, lazy-loaded) */}
      <Suspense>{githubItemOpen && <GitHubItemViewer />}</Suspense>

      {/* Media preview dialog (image/audio/video/pdf — global, lazy-loaded) */}
      <Suspense>
        {mediaPreviewOpen && (
          <MediaPreviewDialog
            open={mediaPreviewOpen}
            onOpenChange={(open) => {
              if (!open) useMediaPreviewStore.getState().close();
            }}
            filePath={mediaPreviewPath}
          />
        )}
      </Suspense>
    </>
  );
}

/** The Settings / Preferences dialog, mounted (and its chunk loaded) only while open. */
function SettingsOverlay() {
  const open = useUIStore((s) => s.settingsOpen || s.generalSettingsOpen);
  if (!open) return null;
  return (
    <Suspense>
      <SettingsDialog />
    </Suspense>
  );
}
