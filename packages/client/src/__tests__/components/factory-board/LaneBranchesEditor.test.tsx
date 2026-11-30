import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

// The lane's branch editor (openspec factory-lanes): a dialog with one searchable
// branch dropdown per branch, opened on the lane's current choice.

const setBranches = vi.fn();
mock.module('@/data/factory/actions', () => ({
  setFactoryLaneBranches: (input: unknown) => {
    setBranches(input);
    return okAsync({ baseBranch: null, finishBranch: 'qa', baseChanged: false });
  },
}));
mock.module('@/data/hooks', () => ({ useDataQuery: () => ({ data: undefined }) }));
// The real picker is a popover list; a button that picks `qa` stands in for it.
mock.module('@/components/SearchablePicker', () => ({
  BranchPicker: ({
    selected,
    placeholder,
    onChange,
    testId,
  }: {
    selected: string;
    placeholder?: string;
    onChange: (branch: string) => void;
    testId?: string;
  }) => (
    <button type="button" data-testid={testId} onClick={() => onChange('qa')}>
      {selected || placeholder}
    </button>
  ),
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string, vars?: Record<string, unknown>) =>
      (typeof fallback === 'string' ? fallback : key).replace(/\{\{(\w+)\}\}/g, (_m, name) =>
        String(vars?.[name] ?? ''),
      ),
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const { LaneBranchesEditor } = await import('@/components/factory-board/LaneBranchesEditor');
const { TooltipProvider } = await import('@/components/ui/tooltip');

// SAFETY: the editor reads only these fields of the lane.
const lane = (over: Partial<FactoryQueueLane> = {}) =>
  ({
    projectId: 'p1',
    name: 'posthog',
    baseBranch: null,
    finishBranch: null,
    resolvedBaseBranch: 'main',
    resolvedFinishBranch: 'main',
    state: 'active',
    syncState: 'idle',
    finishPrNumber: null,
    ...over,
  }) as FactoryQueueLane;

const renderEditor = (value: FactoryQueueLane) =>
  render(
    <TooltipProvider>
      <LaneBranchesEditor lane={value} testKey="p1:posthog" />
    </TooltipProvider>,
  );

beforeEach(() => setBranches.mockClear());

describe('LaneBranchesEditor', () => {
  test('opens a dialog on the branches the lane follows now', async () => {
    renderEditor(lane());
    fireEvent.click(screen.getByTestId('factory-view-lane-edit-branches-p1:posthog'));
    expect(
      await screen.findByTestId('factory-view-lane-branches-dialog-p1:posthog'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('factory-view-lane-base-input-p1:posthog')).toHaveTextContent(
      'Factory setting (main)',
    );
    expect(screen.getByTestId('factory-view-lane-finish-input-p1:posthog')).toHaveTextContent(
      'Factory setting (main)',
    );
  });

  test('saves only the branch picked in the dropdown', async () => {
    renderEditor(lane());
    fireEvent.click(screen.getByTestId('factory-view-lane-edit-branches-p1:posthog'));
    fireEvent.click(await screen.findByTestId('factory-view-lane-finish-input-p1:posthog'));
    fireEvent.click(screen.getByTestId('factory-view-lane-branches-save-p1:posthog'));
    await waitFor(() =>
      expect(setBranches).toHaveBeenCalledWith({
        projectId: 'p1',
        name: 'posthog',
        finishBranch: 'qa',
      }),
    );
  });

  test('a lane being synced shows its base but cannot change it', async () => {
    renderEditor(lane({ baseBranch: 'develop', syncState: 'merging' }));
    fireEvent.click(screen.getByTestId('factory-view-lane-edit-branches-p1:posthog'));
    const base = await screen.findByTestId('factory-view-lane-base-input-p1:posthog');
    expect(base.tagName).toBe('SPAN');
    expect(base).toHaveTextContent('develop');
  });

  test('no pencil once the final pull request is open', () => {
    renderEditor(lane({ finishPrNumber: 12 }));
    expect(screen.queryByTestId('factory-view-lane-edit-branches-p1:posthog')).toBeNull();
  });
});
