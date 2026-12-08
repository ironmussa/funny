import { describe, expect, test } from 'bun:test';

import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';

import { ComposerSelect } from '../composer';
import { GpuixUiProvider } from '../theme';

describe('composer select', () => {
  // The native renderer opens a real window on Windows and macOS; pre-push sets
  // FUNNY_SKIP_NATIVE_WINDOW_TESTS so a push does not pop windows (CI runs them).
  const nativeTest =
    hasNativeTestRenderer && !process.env.FUNNY_SKIP_NATIVE_WINDOW_TESTS ? test : test.skip;

  nativeTest('shows the selected item label after its prefix, not the raw value', () => {
    const root = createTestRoot({ width: 400, height: 120 });
    root.render(
      <GpuixUiProvider>
        <div style={{ width: 360, height: 80 }}>
          <ComposerSelect
            testId="model"
            prefix="Claude"
            value="opus-5.5"
            items={[
              { value: 'opus-5.5', label: 'Opus 5.5' },
              { value: 'sonnet-5.5', label: 'Sonnet 5.5' },
            ]}
            onValueChange={() => undefined}
          />
        </div>
      </GpuixUiProvider>,
    );
    const painted = root.renderer.getPaintedText();
    expect(painted).toContain('Claude');
    expect(painted).toContain('Opus 5.5');
    expect(painted).not.toContain('opus-5.5');
    root.unmount();
  });
});
