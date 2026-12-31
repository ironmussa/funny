import { afterEach, describe, expect, mock, test } from 'bun:test';

import { act, renderHook, waitFor } from '@testing-library/react';

import { useGridThreadOpener } from '@/components/live-columns/grid-thread-opener';
import {
  showLatestInGrid,
  useLatestMessageRequest,
  useLatestMessageScroll,
} from '@/components/live-columns/latest-message-request';
import type { MessageStreamHandle } from '@/components/thread/MessageStream';

function renderColumn(threadId: string, loading = false) {
  const scrollToBottom = mock(() => {});
  const handle: MessageStreamHandle = {
    scrollToBottom,
    scrollViewport: null,
    expandToItem: () => {},
    hasHiddenItems: () => false,
    captureScrollAnchor: () => {},
    restoreScrollAnchor: () => {},
  };
  const streamRef = { current: handle };
  const view = renderHook(
    (props: { loading: boolean }) => useLatestMessageScroll(streamRef, threadId, props.loading),
    { initialProps: { loading } },
  );
  return { scrollToBottom, ...view };
}

afterEach(() => {
  useGridThreadOpener.getState().setOpen(null);
  useLatestMessageRequest.setState({ threadId: null });
});

describe('showLatestInGrid', () => {
  test('a thread already open and selected goes to its last message, each time', async () => {
    const open = mock((_threadId: string) => {});
    useGridThreadOpener.getState().setOpen(open);
    const column = renderColumn('t1');
    const other = renderColumn('t2');

    act(() => showLatestInGrid('t1', () => {}));
    await waitFor(() => expect(column.scrollToBottom).toHaveBeenCalledTimes(1));
    act(() => showLatestInGrid('t1', () => {}));
    await waitFor(() => expect(column.scrollToBottom).toHaveBeenCalledTimes(2));

    expect(open).toHaveBeenCalledWith('t1');
    expect(other.scrollToBottom).not.toHaveBeenCalled();
  });

  test('a thread still loading goes there once its conversation is shown', async () => {
    const column = renderColumn('t1', true);
    act(() => showLatestInGrid('t1', () => {}));
    expect(useLatestMessageRequest.getState().threadId).toBe('t1');

    column.rerender({ loading: false });

    await waitFor(() => expect(column.scrollToBottom).toHaveBeenCalledTimes(1));
    expect(useLatestMessageRequest.getState().threadId).toBeNull();
  });
});
