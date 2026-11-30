import { describe, expect, mock, test } from 'bun:test';

import type { FileDiffSummary } from '@funny/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import {
  type CommitDraftPanelProps,
  CommitDraftDialog,
} from '@/components/review-pane/CommitDraftPanel';

import { renderWithProviders } from '../helpers/render';

const FILE = { path: 'a.ts', status: 'modified', staged: false } as FileDiffSummary;

function props(overrides: Partial<CommitDraftPanelProps> = {}): CommitDraftPanelProps {
  return {
    summaries: [FILE],
    commitInProgress: false,
    commitTitle: 'feat: x',
    commitBody: '',
    setCommitTitle: () => {},
    setCommitBody: () => {},
    generatingMsg: false,
    handleGenerateCommitMsg: () => {},
    selectedAction: 'commit',
    setSelectedAction: () => {},
    actionInProgress: null,
    isOnDifferentBranch: false,
    gitStatus: undefined,
    canCommit: true,
    handleCommitAction: () => {},
    isAgentRunning: false,
    effectiveThreadId: 't1',
    hasRebaseConflict: false,
    baseBranch: 'master',
    isWorktree: false,
    handleOpenInEditorConflict: () => {},
    handleAskAgentResolve: () => {},
    ...overrides,
  };
}

describe('CommitDraftDialog', () => {
  test('the draft stays closed until the toolbar button opens it', async () => {
    renderWithProviders(<CommitDraftDialog {...props()} />);

    expect(screen.queryByTestId('review-commit-title')).toBeNull();
    fireEvent.click(screen.getByTestId('review-commit-open'));
    await waitFor(() => expect(screen.getByTestId('review-commit-title')).toBeInTheDocument());
  });

  test('submitting runs the action and closes the dialog', async () => {
    const handleCommitAction = mock(() => {});
    renderWithProviders(<CommitDraftDialog {...props({ handleCommitAction })} />);

    fireEvent.click(screen.getByTestId('review-commit-open'));
    fireEvent.click(await screen.findByTestId('review-commit-execute'));

    expect(handleCommitAction).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('review-commit-title')).toBeNull());
  });

  test('no button with nothing to commit or for a read-only viewer', () => {
    const { rerender } = renderWithProviders(<CommitDraftDialog {...props({ summaries: [] })} />);
    expect(screen.queryByTestId('review-commit-open')).toBeNull();

    rerender(<CommitDraftDialog {...props({ readOnly: true })} />);
    expect(screen.queryByTestId('review-commit-open')).toBeNull();
  });
});
