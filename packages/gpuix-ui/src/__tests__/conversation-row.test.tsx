import { describe, expect, test } from 'bun:test';

import { referenceDark } from '@funny/ui-contracts/tokens';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';

import { ConversationRow } from '../conversation';
import { GpuixUiProvider } from '../theme';

describe('conversation row', () => {
  // The native renderer opens a real window on Windows and macOS; pre-push sets
  // FUNNY_SKIP_NATIVE_WINDOW_TESTS so a push does not pop windows (CI runs them).
  const nativeTest =
    hasNativeTestRenderer && !process.env.FUNNY_SKIP_NATIVE_WINDOW_TESTS ? test : test.skip;

  nativeTest('centers its column inside a virtual list wider than the column', () => {
    const root = createTestRoot({ width: 1200, height: 400 });
    root.render(
      <GpuixUiProvider>
        <div style={{ width: 1100, height: 300 }}>
          <virtual-list
            itemCount={1}
            estimatedItemHeight={40}
            style={{ width: '100%', height: '100%' }}
          >
            <ConversationRow testId="row">
              <div testId="row-content" style={{ height: 20 }} />
            </ConversationRow>
          </virtual-list>
        </div>
      </GpuixUiProvider>,
    );
    const list = root.renderer.findByType('virtual-list')[0]!;
    const listBox = root.renderer.getElementBounds(list.parentId!)!;
    const content = root.renderer.findByTestId('row-content')!;
    const contentBox = root.renderer.getElementBounds(content.id)!;
    expect(contentBox.width).toBe(referenceDark.layout.conversationMaximumWidth);
    const leftGap = contentBox.x - listBox.x;
    const rightGap = listBox.x + listBox.width - (contentBox.x + contentBox.width);
    expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(1);
    root.unmount();
  });
});
