import { describe, test, expect, mock } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';

import { ThreadPowerline } from '@/components/ThreadPowerline';
import { buildThread } from '@/data/threads/testing';

import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      const templates: Record<string, string> = {
        'powerline.tooltipLocalBranch': 'Local branch: {{branch}}',
        'powerline.tooltipBaseBranch': 'Base branch: {{branch}}',
        'powerline.tooltipWorktree': 'Worktree branch: {{branch}}',
        'powerline.tooltipFromBase': '(from {{branch}})',
        'powerline.tooltipSandbox': '{{project}} — running in a cloud sandbox',
      };
      return Object.entries(values ?? {}).reduce(
        (message, [name, value]) => message.replaceAll(`{{${name}}}`, value),
        templates[key] ?? key,
      );
    },
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

/** Minimal thread mock — only the fields ThreadPowerline reads. */
function mockThread(overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id: 'thread-1',
    projectId: 'proj-1',
    userId: 'user-1',
    title: 'Test thread',
    status: 'idle',
    provider: 'claude-sdk',
    ...overrides,
  });
}

describe('ThreadPowerline', () => {
  describe('compact', () => {
    function renderCompact(thread: Thread) {
      renderWithProviders(<ThreadPowerline thread={thread} projectName="funny" compact />);
      return screen.getByTestId('powerline-segment-project');
    }

    test('is one chip with the project name and no branch', () => {
      const chip = renderCompact(mockThread({ mode: 'worktree', branch: 'funny/feat-x' }));
      expect(chip).toHaveTextContent('funny');
      expect(screen.queryByText('funny/feat-x')).toBeNull();
      expect(screen.queryByTestId('powerline-segment-worktree-branch')).toBeNull();
      expect(screen.queryByTestId('powerline-segment-branch')).toBeNull();
    });

    test('a worktree thread gets the worktree icon', () => {
      const chip = renderCompact(mockThread({ mode: 'worktree', branch: 'funny/feat-x' }));
      expect(chip.querySelector('.lucide-folder-git-2')).not.toBeNull();
      expect(chip.querySelector('.lucide-git-branch')).toBeNull();
    });

    test('a local thread gets the folder icon', () => {
      const chip = renderCompact(mockThread({ mode: 'local', branch: 'master' }));
      expect(chip.querySelector('.lucide-folder')).not.toBeNull();
      expect(chip.querySelector('.lucide-folder-git-2')).toBeNull();
    });
  });

  test('a worktree thread shows only its own branch; the base branch is not a segment', () => {
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'worktree', baseBranch: 'master', branch: 'funny/feat-x' })}
        projectName="funny"
      />,
    );

    expect(screen.getByTestId('powerline-segment-project')).toBeInTheDocument();
    expect(screen.queryByTestId('powerline-segment-branch')).not.toBeInTheDocument();
    expect(screen.getByTestId('powerline-segment-worktree-branch')).toHaveTextContent(
      'funny/feat-x',
    );
  });

  test('a worktree with no branch yet shows its base branch', () => {
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'worktree', baseBranch: 'master', branch: undefined })}
        projectName="funny"
      />,
    );

    expect(screen.getByTestId('powerline-segment-branch')).toHaveTextContent('master');
    expect(screen.queryByTestId('powerline-segment-worktree-branch')).not.toBeInTheDocument();
  });

  test('collapses the base-branch segment when it equals the worktree branch', () => {
    // Regression: ingested threads default baseBranch to branch, which previously
    // rendered two identical segments (project › branch › branch).
    const dup = 'backend-v2/gol-778-throttle-webhooks-pasarela-JcNTvG';
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'worktree', baseBranch: dup, branch: dup })}
        projectName="backend-v2"
      />,
    );

    // No redundant base-branch segment — only the worktree branch remains.
    expect(screen.queryByTestId('powerline-segment-branch')).not.toBeInTheDocument();
    expect(screen.getByTestId('powerline-segment-worktree-branch')).toHaveTextContent(dup);
    expect(screen.getByTestId('powerline-segment-project')).toHaveTextContent('backend-v2');
  });

  test('renders the PR badge when gitStatus carries PR metadata', () => {
    // Regression: the PR number showed in surfaces with their own PRBadge
    // (sidebar, Activity) but not in the shared ThreadPowerline (prompt footer,
    // Kanban, ThreadPicker). A clean branch with an open PR must still show it.
    const gitStatus: GitStatusInfo = {
      threadId: 'thread-1',
      branchKey: 'thread-1:master',
      state: 'clean',
      dirtyFileCount: 0,
      unpushedCommitCount: 0,
      unpulledCommitCount: 0,
      hasRemoteBranch: true,
      isMergedIntoBase: false,
      linesAdded: 0,
      linesDeleted: 0,
      prNumber: 51,
      prState: 'OPEN',
      prUrl: 'https://github.com/org/repo/pull/51',
    };
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'local', baseBranch: 'master' })}
        projectName="funny"
        gitStatus={gitStatus}
        prBadgeTestId="thread-pr-badge-thread-1"
      />,
    );

    const badge = screen.getByTestId('thread-pr-badge-thread-1');
    expect(badge).toHaveTextContent('#51');
    expect(screen.getByTestId('thread-pr-badge-thread-1-external')).toHaveAttribute(
      'href',
      'https://github.com/org/repo/pull/51',
    );
  });

  test('the diff chip is the same shadcn chip badge as the PR chip beside it', () => {
    const gitStatus: GitStatusInfo = {
      threadId: 'thread-1',
      branchKey: 'thread-1:master',
      state: 'dirty',
      dirtyFileCount: 2,
      unpushedCommitCount: 0,
      unpulledCommitCount: 0,
      hasRemoteBranch: true,
      isMergedIntoBase: false,
      linesAdded: 5,
      linesDeleted: 3,
      prNumber: 51,
      prState: 'OPEN',
    };
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'local', baseBranch: 'master' })}
        projectName="funny"
        gitStatus={gitStatus}
        prBadgeTestId="pr"
      />,
    );

    const diffChip = screen.getByText('+5').closest('[data-slot="badge"]');
    const prChip = screen.getByTestId('pr').closest('[data-slot="badge"]');
    expect(diffChip).not.toBeNull();
    expect(prChip).not.toBeNull();
    for (const cls of ['h-chip', 'bg-chip', 'rounded-full', 'chip-text']) {
      expect(diffChip!.className).toContain(cls);
      expect(prChip!.className).toContain(cls);
    }
    expect(diffChip!.className).not.toContain('border-border');
  });

  describe('the diff chip as a button', () => {
    const dirty: GitStatusInfo = {
      threadId: 'thread-1',
      branchKey: 'thread-1:master',
      state: 'dirty',
      dirtyFileCount: 4,
      unpushedCommitCount: 0,
      unpulledCommitCount: 0,
      hasRemoteBranch: true,
      isMergedIntoBase: false,
      linesAdded: 70,
      linesDeleted: 13,
    };

    test('opens the uncommitted changes when the footer asks for it', () => {
      const onDiffClick = mock(() => {});
      renderWithProviders(
        <ThreadPowerline
          thread={mockThread({ mode: 'local', baseBranch: 'master' })}
          projectName="funny"
          gitStatus={dirty}
          onDiffClick={onDiffClick}
          data-testid="prompt-powerline"
        />,
      );
      const button = screen.getByTestId('prompt-powerline-diff');
      expect(button.tagName).toBe('BUTTON');
      expect(button).toHaveTextContent('+70');
      fireEvent.click(button);
      expect(onDiffClick).toHaveBeenCalledTimes(1);
    });

    test('stays a plain chip elsewhere (sidebar, kanban)', () => {
      renderWithProviders(
        <ThreadPowerline
          thread={mockThread({ mode: 'local', baseBranch: 'master' })}
          projectName="funny"
          gitStatus={dirty}
          data-testid="prompt-powerline"
        />,
      );
      expect(screen.queryByTestId('prompt-powerline-diff')).toBeNull();
      expect(screen.getByText('+70').closest('button')).toBeNull();
    });
  });

  // Regression: the dim came only from a missing worktree, so a done thread
  // dimmed while funny removed its worktree, then went back to normal.
  describe('a thread moved to Done', () => {
    const dim = (container: HTMLElement) => container.querySelector('.opacity-50');

    test('stays dimmed once its worktree is gone from the row, without saying it is missing', () => {
      const { container } = renderWithProviders(
        <ThreadPowerline
          thread={mockThread({ mode: 'worktree', stage: 'done', worktreePath: undefined })}
          projectName="funny"
        />,
      );
      expect(dim(container)).toHaveAttribute('data-thread-done', 'true');
      expect(dim(container)).not.toHaveAttribute('data-worktree-missing');
      expect(container).not.toHaveTextContent('missingWorktree.chip');
    });

    test('is dimmed the same while its worktree is being removed', () => {
      const { container } = renderWithProviders(
        <ThreadPowerline
          thread={mockThread({ mode: 'worktree', stage: 'done', worktreePath: '/wt/x' })}
          projectName="funny"
          gitStatus={{ worktreeMissing: true } as GitStatusInfo}
        />,
      );
      expect(dim(container)).toHaveAttribute('data-thread-done', 'true');
      expect(container).not.toHaveTextContent('missingWorktree.chip');
    });

    test('a thread in review is not dimmed', () => {
      const { container } = renderWithProviders(
        <ThreadPowerline thread={mockThread({ stage: 'review' })} projectName="funny" />,
      );
      expect(dim(container)).toBeNull();
    });
  });

  test('local thread keeps its single branch segment', () => {
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'local', baseBranch: 'master' })}
        projectName="funny"
      />,
    );

    expect(screen.getByTestId('powerline-segment-branch')).toHaveTextContent('master');
    expect(screen.queryByTestId('powerline-segment-worktree-branch')).not.toBeInTheDocument();
  });

  test('a sandbox thread says it runs in the cloud, not in the local folder', async () => {
    const localPath = '/mnt/windows/Users/me/funny';
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'local', runtime: 'sandbox' })}
        projectName="funny"
        projectTooltip={localPath}
      />,
    );

    const project = screen.getByTestId('powerline-segment-project');
    fireEvent.pointerEnter(project, { pointerType: 'mouse' });
    fireEvent.mouseEnter(project);
    fireEvent.mouseMove(project);

    expect(await screen.findAllByText('funny — running in a cloud sandbox')).not.toHaveLength(0);
    expect(screen.queryByText(localPath)).not.toBeInTheDocument();
  });

  test('a local thread keeps the project path as its tooltip', async () => {
    const localPath = '/mnt/windows/Users/me/funny';
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'local' })}
        projectName="funny"
        projectTooltip={localPath}
      />,
    );

    const project = screen.getByTestId('powerline-segment-project');
    fireEvent.pointerEnter(project, { pointerType: 'mouse' });
    fireEvent.mouseEnter(project);
    fireEvent.mouseMove(project);

    expect(await screen.findAllByText(localPath)).not.toHaveLength(0);
  });

  test('local branch tooltip includes the full branch name', async () => {
    const branch = 'goliiive/v2/argenisleon/gol-782-seclow-d4-s3-key-injection-via-typ';
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'local', baseBranch: branch })}
        projectName="goliiive-v2"
      />,
    );

    const branchEl = screen.getByTestId('powerline-segment-branch');
    fireEvent.pointerEnter(branchEl, { pointerType: 'mouse' });
    fireEvent.mouseEnter(branchEl);
    fireEvent.mouseMove(branchEl);

    expect(await screen.findAllByText(`Local branch: ${branch}`)).not.toHaveLength(0);
  });

  test('worktree tooltip names the full branch, its base branch and its directory', async () => {
    const branch = 'goliiive-v2/argenisleon/gol-782-seclow-d4-s3-key-injection-via-typ';
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({
          mode: 'worktree',
          baseBranch: 'main',
          branch,
          worktreePath: '/home/user/.funny-worktrees/goliiive-v2-worktree',
        })}
        projectName="goliiive-v2"
      />,
    );

    const wtBranch = screen.getByTestId('powerline-segment-worktree-branch');
    fireEvent.pointerEnter(wtBranch, { pointerType: 'mouse' });
    fireEvent.mouseEnter(wtBranch);
    fireEvent.mouseMove(wtBranch);

    expect(
      await screen.findAllByText(`Worktree branch: ${branch} (from main) — goliiive-v2-worktree`),
    ).not.toHaveLength(0);
  });

  test('showTooltips={false} renders no segment tooltip (sidebar)', async () => {
    const branch = 'funny/feat-x';
    renderWithProviders(
      <ThreadPowerline
        thread={mockThread({ mode: 'worktree', baseBranch: 'main', branch })}
        projectName="funny"
        showTooltips={false}
      />,
    );

    const wtBranch = screen.getByTestId('powerline-segment-worktree-branch');
    fireEvent.pointerEnter(wtBranch, { pointerType: 'mouse' });
    fireEvent.mouseEnter(wtBranch);
    fireEvent.mouseMove(wtBranch);

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByText(`Worktree branch: ${branch}`)).toBeNull();
  });
});
