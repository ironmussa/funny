/** Which composer takes the caret when it mounts (`usePromptDraft`). */
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { renderHook } from '@testing-library/react';

import { usePromptDraft } from '@/hooks/use-prompt-draft';
import { setThreadRoute } from '@/lib/thread-focus';
import { useUIStore } from '@/stores/ui-store';

function mountComposer(threadId: string | undefined) {
  const focus = mock(() => {});
  const focusIfFree = mock(() => {});
  const editor = { focus, focusIfFree, clear() {}, setContent() {}, getJSON: () => undefined };
  renderHook(() =>
    usePromptDraft({
      // SAFETY: the hook only calls the methods above on mount and unmount.
      editorRef: { current: editor as never },
      attachmentsRef: { current: null },
      effectiveThreadId: threadId,
      threadIdRef: { current: threadId },
      stopRecordingRef: { current: () => {} },
      running: true,
      loading: true,
    }),
  );
  return { focus, focusIfFree };
}

describe('the caret when a composer mounts in the grid', () => {
  afterEach(() => {
    setThreadRoute({ threadId: null, grid: false });
    useUIStore.setState({ gridSelectedThreadId: null });
  });

  // Regression: any column that loaded or scrolled into view took the caret
  // from the thread just opened from a toast, or from the new thread's prompt.
  test('a column that is not the selected one only takes a free caret', () => {
    setThreadRoute({ threadId: null, grid: true });
    useUIStore.setState({ gridSelectedThreadId: 'selected' });
    const other = mountComposer('other');
    expect(other.focus).not.toHaveBeenCalled();
    expect(other.focusIfFree).toHaveBeenCalled();
  });

  test('the selected column and a new thread take it', () => {
    setThreadRoute({ threadId: null, grid: true });
    useUIStore.setState({ gridSelectedThreadId: 'selected' });
    expect(mountComposer('selected').focus).toHaveBeenCalled();
    expect(mountComposer(undefined).focus).toHaveBeenCalled();
  });
});
