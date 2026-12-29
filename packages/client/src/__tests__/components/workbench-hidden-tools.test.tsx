import { beforeEach, expect, mock, test, vi } from 'bun:test';

import { render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, Suspense, useEffect } from 'react';

import { DockPanelVisibleContext } from '@/components/dockview/panel-visibility';
import {
  ReviewPaneContext,
  type ReviewPaneContextValue,
} from '@/components/review-pane/review-pane-context';
import { ToolContent } from '@/components/workbench/tool-components';

const drawn = vi.fn();
const subscribed = vi.fn();
const unsubscribed = vi.fn();

mock.module('@/components/GitHubProjectGate', () => ({
  GitHubProjectGate: ({ children }: { children: ReactNode }) => children,
}));
mock.module('@/components/ActionsTab', () => ({
  ActionsTab: ({ projectId, visible }: { projectId: string; visible: boolean }) => {
    drawn(projectId);
    useEffect(() => {
      subscribed();
      return unsubscribed;
    }, []);
    return (
      <div data-testid="runs" data-visible={visible}>
        {projectId}
      </div>
    );
  },
}));

/** The Actions tab of the workbench while the open thread is one of `project`. */
function actionsTab(project: string, shown: boolean) {
  const read: Partial<ReviewPaneContextValue> = {
    remoteCheckProjectId: project,
    reviewPaneOpen: true,
  };
  // SAFETY: the Actions panel reads these fields only.
  const review = read as ReviewPaneContextValue;
  return (
    <ReviewPaneContext.Provider value={review}>
      <DockPanelVisibleContext.Provider value={shown}>
        <Suspense>
          <ToolContent id="actions" />
        </Suspense>
      </DockPanelVisibleContext.Provider>
    </ReviewPaneContext.Provider>
  );
}

/** React draws a hidden tree when the page is idle: let it. */
const idle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => vi.clearAllMocks());

test('a hidden Actions tab is not drawn when the open thread changes, and is current once shown', async () => {
  // Regression: every click on a grid column drew the hidden tab's whole run
  // list again, and the page froze meanwhile.
  const { rerender } = render(actionsTab('p1', true));
  await waitFor(() => expect(screen.getByTestId('runs')).toHaveTextContent('p1'));

  rerender(actionsTab('p1', false));
  await idle();
  drawn.mockClear();

  rerender(actionsTab('p2', false));
  rerender(actionsTab('p3', false));
  await idle();
  expect(drawn).not.toHaveBeenCalled();
  expect(unsubscribed).toHaveBeenCalledTimes(1);

  rerender(actionsTab('p3', true));
  expect(screen.getByTestId('runs')).toHaveTextContent('p3');
  expect(screen.getByTestId('runs')).toHaveAttribute('data-visible', 'true');
  expect(subscribed).toHaveBeenCalledTimes(2);
  // It never shows a thread that was open while it was hidden.
  expect(drawn.mock.calls.flat()).not.toContain('p2');
});
