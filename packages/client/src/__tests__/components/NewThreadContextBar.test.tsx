import { beforeEach, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { PromptContextBar } from '@/components/prompt-input/PromptChrome';
import { NewThreadContextBar, NewThreadGreeting } from '@/components/thread/NewThreadContextBar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { buildProject, seedProjects } from '@/data/projects/testing';

const branchState = (() => ({
  branches: ['main', 'develop'],
  remoteBranches: [],
  defaultBranch: 'main',
  loading: false,
  selectedBranch: 'main',
  currentBranch: 'main',
  setSelectedBranch: vi.fn(),
}))();
const ensureBranch = (() => vi.fn())();
mock.module('@tanstack/react-virtual', () => ({
  useVirtualizer: () => ({
    measure: vi.fn(),
    scrollToIndex: vi.fn(),
    getTotalSize: () => 0,
    getVirtualItems: () => [],
  }),
}));
mock.module('@/hooks/use-branch-switch', () => ({
  useBranchSwitch: () => ({ ensureBranch, branchSwitchDialog: null }),
}));
mock.module('@/components/PromptInputUI', async () => await import('@/lib/git-remote-url'));
mock.module('@/stores/project-store', () => ({
  useProjectStore: (selector: (state: unknown) => unknown) =>
    selector({
      projects: ['one', 'two'].map((id) => ({ id, name: id, path: '/mnt/windows/repo' })),
    }),
}));
mock.module('@/stores/branch-picker-store', () => ({
  useBranchPickerStore: (selector: (state: unknown) => unknown) => selector(branchState),
}));

function bar(projectId?: string) {
  return (
    <TooltipProvider>
      <NewThreadContextBar projectId={projectId} />
    </TooltipProvider>
  );
}

beforeEach(() => {
  seedProjects(
    ['one', 'two'].map((id) => buildProject({ id, name: id, path: '/mnt/windows/repo' })),
  );
  ensureBranch.mockReset().mockResolvedValue(true);
  branchState.setSelectedBranch.mockReset();
  branchState.selectedBranch = 'main';
});

test('powerline branch trigger opens the picker and checks out before updating selection', async () => {
  render(bar('one'));
  const trigger = screen.getByTestId('new-thread-branch-picker');
  expect(trigger.tagName).toBe('BUTTON');
  expect(trigger).not.toHaveAttribute('tabindex', '-1');
  fireEvent.click(trigger);
  const search = await screen.findByRole('textbox');
  fireEvent.change(search, { target: { value: 'develop' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() => expect(ensureBranch).toHaveBeenCalledWith('one', 'develop'));
  await waitFor(() => expect(branchState.setSelectedBranch).toHaveBeenCalledWith('develop'));
});

test('keeps the selected branch when checkout is cancelled', async () => {
  ensureBranch.mockResolvedValue(false);
  render(bar('one'));
  fireEvent.click(screen.getByTestId('new-thread-branch-picker'));
  const search = await screen.findByRole('textbox');
  fireEvent.change(search, { target: { value: 'develop' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() => expect(ensureBranch).toHaveBeenCalledWith('one', 'develop'));
  expect(branchState.setSelectedBranch).not.toHaveBeenCalled();
  expect(screen.getByTestId('new-thread-branch-picker')).toHaveTextContent('main');
});

test('in worktree mode picks the base branch without checking it out', async () => {
  render(
    <TooltipProvider>
      <PromptContextBar show createWorktree>
        <NewThreadContextBar projectId="one" />
      </PromptContextBar>
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByTestId('new-thread-branch-picker'));
  const search = await screen.findByRole('textbox');
  fireEvent.change(search, { target: { value: 'develop' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() => expect(branchState.setSelectedBranch).toHaveBeenCalledWith('develop'));
  expect(ensureBranch).not.toHaveBeenCalled();
});

test('the bar holds only the branch dropdown, and the greeting names the project on its own line', () => {
  render(
    <TooltipProvider>
      <NewThreadGreeting projectId="one" />
      <NewThreadContextBar projectId="one" />
    </TooltipProvider>,
  );
  expect(screen.queryByTestId('powerline-segment-project')).not.toBeInTheDocument();
  expect(screen.queryByTestId('new-thread-repo-link')).not.toBeInTheDocument();
  expect(screen.getByTestId('new-thread-branch-picker')).toHaveTextContent('main');
  expect(screen.queryByTestId('new-thread-powerline')).not.toBeInTheDocument();
  expect(screen.getByTestId('new-thread-greeting-project')).toHaveTextContent('one');
});

test('shows no greeting without a project', () => {
  render(<NewThreadGreeting />);
  expect(screen.queryByTestId('new-thread-greeting')).not.toBeInTheDocument();
});
