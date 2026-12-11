import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import { flushAsyncUpdates } from '../helpers/render';
import { unmockedExport } from '../helpers/unmocked-export';

const getToolCallOutput = vi.fn();
mock.module('@/lib/api/threads', () => ({ threadsApi: { getToolCallOutput } }));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { size?: string }) => (opts?.size ? `${key}:${opts.size}` : key),
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/stores/thread-context', () => ({
  useOptionalThreadId: () => 't1',
  useThreadProjectId: () => undefined,
  useThreadWorktreePath: () => undefined,
  useThreadWorkspacePath: () => undefined,
  useThreadSelector: () => undefined,
  ThreadProvider: unmockedExport,
  useThreadId: unmockedExport,
  useThreadStatus: unmockedExport,
  useOptionalThreadProjectId: unmockedExport,
  useThreadBranch: unmockedExport,
  useThreadMessages: unmockedExport,
  useThreadEvents: unmockedExport,
  useCompactionEvents: unmockedExport,
  useThreadCore: unmockedExport,
  useActiveThreadView: unmockedExport,
  useThreadViewById: unmockedExport,
  useActiveThreadSelect: unmockedExport,
  useThreadViewSelect: unmockedExport,
  getThreadById: unmockedExport,
}));

const { ToolCallCard } = await import('@/components/ToolCallCard');
const { installTestDataLayer, resetTestDataLayer } = await import('../helpers/data-layer-harness');

/** A Bash call run from the shell, so its output shows without expanding. */
function renderTruncated() {
  return render(
    <ToolCallCard
      id="tc1"
      name="Bash"
      author="shell"
      input={{ command: 'cat big.log' }}
      output="HEAD-PART"
      outputTail="TAIL-PART"
      outputTruncated
      outputLength={50_000}
    />,
  );
}

describe('ToolCallCard with a truncated output', () => {
  beforeEach(() => {
    installTestDataLayer();
    getToolCallOutput.mockReset();
  });
  afterEach(() => resetTestDataLayer());

  test('shows the head, the omitted size and the tail, and fetches nothing', async () => {
    const { container } = renderTruncated();
    const text = container.textContent ?? '';
    expect(text).toContain('HEAD-PART');
    expect(text).toContain('tools.outputOmitted:49 KB');
    expect(text).toContain('TAIL-PART');
    expect(text.indexOf('HEAD-PART')).toBeLessThan(text.indexOf('TAIL-PART'));
    expect(screen.getByTestId('tool-output-load-full-tc1')).toBeInTheDocument();
    expect(getToolCallOutput).not.toHaveBeenCalled();
    await flushAsyncUpdates();
  });

  test('"Show full output" loads the whole output through threads.toolCallOutput', async () => {
    getToolCallOutput.mockReturnValue(
      okAsync({ toolCallId: 'tc1', output: 'THE-WHOLE-OUTPUT-TEXT' }),
    );
    const { container } = renderTruncated();

    fireEvent.click(screen.getByTestId('tool-output-load-full-tc1'));

    await waitFor(() => expect(container.textContent).toContain('THE-WHOLE-OUTPUT-TEXT'));
    expect(getToolCallOutput).toHaveBeenCalledWith('t1', 'tc1');
    expect(container.textContent).not.toContain('tools.outputOmitted');
    expect(screen.queryByTestId('tool-output-load-full-tc1')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('a failed load says so and can be retried', async () => {
    getToolCallOutput.mockReturnValueOnce(errAsync({ type: 'INTERNAL', message: 'boom' }));
    renderTruncated();

    fireEvent.click(screen.getByTestId('tool-output-load-full-tc1'));
    await waitFor(() => expect(screen.getByText('tools.loadFullOutputFailed')).toBeInTheDocument());

    getToolCallOutput.mockReturnValueOnce(okAsync({ toolCallId: 'tc1', output: 'SECOND-TRY' }));
    fireEvent.click(screen.getByTestId('tool-output-load-full-tc1'));
    await waitFor(() => expect(screen.getByText(/SECOND-TRY/)).toBeInTheDocument());
    expect(getToolCallOutput).toHaveBeenCalledTimes(2);
    await flushAsyncUpdates();
  });

  test('a whole output shows no notice', async () => {
    render(
      <ToolCallCard
        id="tc2"
        name="Bash"
        author="shell"
        input={{ command: 'echo hi' }}
        output="hi"
      />,
    );
    expect(screen.queryByTestId('tool-output-truncated-tc2')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });
});
