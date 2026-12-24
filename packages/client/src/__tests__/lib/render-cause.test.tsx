import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { render } from '@testing-library/react';

import { DockPanelVisibleContext } from '@/components/dockview/panel-visibility';
import { describeRenderCause } from '@/lib/render-cause';

const metric = vi.fn();
const telemetry = await import('@/lib/telemetry');
mock.module('@/lib/telemetry', () => ({ ...telemetry, metric }));
const { RenderProfiler } = await import('@/components/RenderProfiler');
const { useRenderCause } = await import('@/hooks/use-render-cause');

/** Holds the main thread, as a heavy render does. */
function blockFor(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

describe('describeRenderCause', () => {
  test('names the inputs whose identity changed', () => {
    const rows: string[] = [];
    expect(describeRenderCause(null, { rows })).toBe('mount');
    expect(describeRenderCause({ rows, id: 'a' }, { rows, id: 'b' })).toBe('id');
    expect(describeRenderCause({ rows, id: 'a' }, { rows: [], id: 'b' })).toBe('rows,id');
    expect(describeRenderCause({ rows }, { rows })).toBe('unlisted');
  });

  test('a commit where everything changed names a few and counts the rest', () => {
    const inputs = (value: number) =>
      Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`i${i}`, value]));
    expect(describeRenderCause(inputs(0), inputs(1))).toBe('i0,i1,i2,i3,i4,i5,+3');
  });
});

describe('a measured surface', () => {
  beforeEach(() => metric.mockClear());

  /** Renders for longer than the telemetry's threshold when `slow`. */
  function Surface({ thread, slow }: { thread: string; slow: boolean }) {
    useRenderCause('tool-history', { thread });
    if (slow) blockFor(60);
    return <div>{thread}</div>;
  }
  const tree = (thread: string, visible: boolean, slow = true) => (
    <DockPanelVisibleContext.Provider value={visible}>
      <RenderProfiler surface="tool-history">
        <Surface thread={thread} slow={slow} />
      </RenderProfiler>
    </DockPanelVisibleContext.Provider>
  );
  const reported = () => metric.mock.calls.map(([, , options]) => options.attributes);

  test('says what changed for each long commit and whether its panel is shown', () => {
    const { rerender } = render(tree('t1', true));
    rerender(tree('t2', false));

    expect(reported()).toEqual([
      expect.objectContaining({ phase: 'mount', cause: 'mount', visible: 'true' }),
      expect.objectContaining({ phase: 'update', cause: 'thread', visible: 'false' }),
    ]);
  });

  test('the cause of a short commit is not given to the next one', () => {
    const { rerender } = render(tree('t1', true, false));
    rerender(tree('t2', true, false));
    rerender(tree('t2', true));

    expect(reported()).toEqual([expect.objectContaining({ cause: 'unlisted' })]);
  });
});
