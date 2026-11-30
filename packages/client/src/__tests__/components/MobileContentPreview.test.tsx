import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import {
  MobileContentPreview,
  ToolContentArea,
} from '@/components/tool-cards/MobileContentPreview';

import { flushAsyncUpdates } from '../helpers/render';

const viewport = (() => ({ mobile: true }))();
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => viewport.mobile }));
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

beforeEach(() => {
  viewport.mobile = true;
});

describe('mobile thread content', () => {
  test('keeps the preview mounted and inert while opening live content in a separate viewer', async () => {
    const { container, rerender } = render(
      <ToolContentArea>
        <pre>First output</pre>
      </ToolContentArea>,
    );
    const preview = screen.getByTestId('mobile-content-preview');
    expect(preview.querySelector('[inert]')).toBeTruthy();
    expect(container.querySelector('[data-slot="scroll-area-viewport"]')).toBeNull();
    const trigger = screen.getByRole('button', { name: 'tools.viewFullContent' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('First output')).toBeInTheDocument();
    expect(preview).toBeInTheDocument();
    rerender(
      <ToolContentArea>
        <pre>Updated output</pre>
      </ToolContentArea>,
    );
    expect(within(dialog).getByText('Updated output')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'tools.closeViewer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('mobile-content-preview')).toBe(preview);
    await flushAsyncUpdates();
  });

  test('uses the specialized diff viewer when provided', async () => {
    const onExpand = vi.fn();
    render(
      <MobileContentPreview label="View full diff" onExpand={onExpand}>
        <pre>Diff</pre>
      </MobileContentPreview>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'View full diff' }));
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('retains desktop scrolling and has no mobile controls', async () => {
    viewport.mobile = false;
    const { container } = render(
      <ToolContentArea viewportProps={{ className: 'max-h-[50vh]' }}>
        <pre>Output</pre>
      </ToolContentArea>,
    );
    expect(container.querySelector('[data-slot="scroll-area-viewport"]')).toHaveClass(
      'max-h-[50vh]',
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });
});
