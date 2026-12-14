import { describe, expect, mock, test } from 'bun:test';

import type { GitStatusInfo } from '@funny/shared';
import { screen } from '@testing-library/react';

import { ChangesToolbar } from '@/components/review-pane/ChangesToolbar';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const noop = () => {};

function renderToolbar(gitStatus: Partial<GitStatusInfo> | undefined) {
  renderWithProviders(
    <ChangesToolbar
      refresh={noop}
      loading={false}
      handlePull={noop}
      handleFetchOrigin={noop}
      pullInProgress={false}
      fetchInProgress={false}
      handlePushOnly={noop}
      pushInProgress={false}
      remoteUrl="https://github.com/acme/repo"
      setPublishDialogOpen={noop}
      unpushedCommitCount={0}
      threadBranch="feature/x"
      baseBranch="master"
      isOnDifferentBranch
      openMergeDialog={noop}
      mergeInProgress={false}
      setPrDialog={noop}
      summaries={[]}
      checkedFiles={new Set()}
      handleStageSelected={noop}
      handleUnstageAll={noop}
      handleStashSelected={noop}
      handleDiscardAll={noop}
      handleIgnoreFiles={noop}
      actionInProgress={null}
      stashInProgress={false}
      gitStatus={gitStatus as GitStatusInfo | undefined}
      isAgentRunning={false}
    />,
  );
}

describe('ChangesToolbar pull request button', () => {
  test('offers to create a PR when the branch has none', () => {
    renderToolbar(undefined);

    expect(screen.getByTestId('review-create-pr-toolbar')).toBeInTheDocument();
  });

  test('shows no PR button when the branch has one: the branch bar chip shows it', () => {
    renderToolbar({
      prNumber: 647,
      prUrl: 'https://github.com/acme/repo/pull/647',
      prState: 'OPEN',
    });

    expect(screen.queryByTestId('review-create-pr-toolbar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('review-view-pr-toolbar')).not.toBeInTheDocument();
  });
});
