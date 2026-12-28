import { afterEach, expect, mock, test, vi } from 'bun:test';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { CommitDetailDialog } from '@/components/commit-history/CommitDetailDialog';
import { TooltipProvider } from '@/components/ui/tooltip';

const ok = <T,>(value: T) => ({ isOk: () => true, isErr: () => false, value });

const githubPRCommits = vi.fn(async () =>
  ok({
    commits: [
      {
        sha: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        message: 'fix: first squashed commit\n\nDetails of first commit',
        author: { login: 'ada', avatar_url: '' },
        date: '2026-12-18T12:00:00Z',
      },
      {
        sha: '2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        message: 'feat: second squashed commit',
        author: { login: 'ada', avatar_url: '' },
        date: '2026-12-18T13:00:00Z',
      },
    ],
  }),
);

const githubPRFiles = vi.fn(async (_projectId: string, _prNumber: number, commitSha?: string) =>
  ok({
    files:
      commitSha === '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        ? [
            {
              filename: 'src/first-commit-file.ts',
              status: 'modified',
              additions: 4,
              deletions: 1,
              patch: '@@ -1,1 +1,4 @@\n-old\n+new',
            },
          ]
        : [],
  }),
);

mock.module('@/lib/api/git', () => ({
  gitApi: {
    getCommitFiles: async () =>
      ok({ files: [{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0 }] }),
    getCommitBody: async () => ok({ body: '' }),
    getCommitFileDiff: async () => ok({ diff: '' }),
  },
}));

mock.module('@/lib/api', () => ({
  api: {
    githubPRCommits,
    githubPRFiles,
  },
}));

afterEach(() => {
  cleanup();
  githubPRCommits.mockClear();
  githubPRFiles.mockClear();
});

function commit(
  hash: string,
  body: string,
  squash?: { pullRequest: number; title: string; commits: string[] },
) {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    author: 'Ada',
    authorEmail: 'ada@example.com',
    authoredAt: 0,
    message: `Commit ${hash}`,
    body,
    squash,
  };
}

function renderDialog(
  hash: string,
  body: string,
  opts?: {
    squash?: { pullRequest: number; title: string; commits: string[] };
    remoteProjectId?: string | null;
  },
) {
  return (
    <TooltipProvider>
      <CommitDetailDialog
        selectedCommit={commit(hash, body, opts?.squash)}
        selectedHash={hash}
        effectiveThreadId="thread-1"
        projectModeId={null}
        remoteProjectId={opts?.remoteProjectId}
        githubAvatarBySha={new Map()}
        onClose={() => {}}
        onAfterAction={() => {}}
      />
    </TooltipProvider>
  );
}

test('a new commit shows its own body and clears the file filter', async () => {
  const { rerender } = render(renderDialog('aaaaaaaaaa', 'Body of A'));
  expect(screen.getByText('Body of A')).toBeInTheDocument();

  const filter = await screen.findByPlaceholderText('Filter files…');
  fireEvent.change(filter, { target: { value: 'src/' } });
  expect(filter).toHaveValue('src/');

  act(() => {
    rerender(renderDialog('bbbbbbbbbb', 'Body of B'));
  });

  expect(screen.getByText('Body of B')).toBeInTheDocument();
  expect(screen.queryByText('Body of A')).toBeNull();
  await waitFor(() => expect(screen.getByPlaceholderText('Filter files…')).toHaveValue(''));
});

test('a non-squash commit does not show the commits dropdown', async () => {
  render(renderDialog('aaaaaaaaaa', 'Plain commit', { remoteProjectId: 'proj-1' }));
  await screen.findByPlaceholderText('Filter files…');
  expect(screen.queryByTestId('commit-detail-squash-bar')).toBeNull();
  expect(githubPRCommits).not.toHaveBeenCalled();
});

test('a squash commit loads PR commits into the dropdown and switches files on selection', async () => {
  render(
    renderDialog('84715e24d0', '* fix: first squashed commit\n\n* feat: second squashed commit', {
      remoteProjectId: 'proj-1',
      squash: {
        pullRequest: 665,
        title: 'Publish local master',
        commits: ['fix: first squashed commit', 'feat: second squashed commit'],
      },
    }),
  );

  await waitFor(() => expect(githubPRCommits).toHaveBeenCalledWith('proj-1', 665));
  const trigger = await screen.findByTestId('commit-detail-commit-select');
  await waitFor(() => expect(trigger).toHaveTextContent('All commits (2)'));

  fireEvent.click(trigger);
  const firstCommitOption = await screen.findByTestId('commit-detail-commit-1111111');
  fireEvent.pointerDown(firstCommitOption);
  fireEvent.mouseDown(firstCommitOption);
  fireEvent.pointerUp(firstCommitOption);
  fireEvent.click(firstCommitOption);

  await waitFor(() =>
    expect(githubPRFiles).toHaveBeenCalledWith(
      'proj-1',
      665,
      '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ),
  );
  await waitFor(() => expect(screen.getByText(/Details of first commit/)).toBeInTheDocument());
});
