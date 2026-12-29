import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { internal } from '@funny/shared/errors';
import { act, render, waitFor } from '@testing-library/react';
import { errAsync, ResultAsync } from 'neverthrow';

import { useGithubBrowseBaseUrl } from '@/components/commit-graph/use-graph-remote-data';
import { projectRemoteMayHaveChanged } from '@/data/git/remote';
import { useProjectGitHubRepoUrl } from '@/data/projects/hooks';
import { gitApi } from '@/lib/api/git';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const REMOTE = 'git@github.com:acme/app.git';
const BROWSE = 'https://github.com/acme/app';

/** Every request waits for its `answer`, so readers can come and go meanwhile. */
function spyOnRemote() {
  const answers: Array<() => void> = [];
  const spy = spyOn(gitApi, 'projectGetRemoteUrl').mockImplementation(() =>
    ResultAsync.fromSafePromise(
      new Promise<{ remoteUrl: string | null }>((resolve) => {
        answers.push(() => resolve({ remoteUrl: REMOTE }));
      }),
    ),
  );
  return { spy, answerAll: () => answers.splice(0).forEach((answer) => answer()) };
}

function Chip() {
  return <span data-testid="chip">{useProjectGitHubRepoUrl('p1') ?? 'none'}</span>;
}

function Graph() {
  return <span data-testid="graph">{useGithubBrowseBaseUrl('p1') ?? 'none'}</span>;
}

let remote: ReturnType<typeof spyOnRemote>;
beforeEach(() => {
  installTestDataLayer();
  remote = spyOnRemote();
});
afterEach(() => {
  remote.spy.mockRestore();
  resetTestDataLayer();
});

describe("a project's remote", () => {
  test('the graph and the chips share one request', async () => {
    const view = render(
      <>
        <Graph />
        <Chip />
      </>,
    );
    await act(async () => remote.answerAll());
    await waitFor(() => expect(view.getByTestId('graph').textContent).toBe(BROWSE));
    expect(view.getByTestId('chip').textContent).toBe(BROWSE);
    expect(remote.spy).toHaveBeenCalledTimes(1);
  });

  // Regression: the request was cancelled with its last reader, so rows that
  // came and went while a page loaded sent it again each time.
  test('a reader that leaves before the answer does not make the next one ask again', async () => {
    render(<Chip />).unmount();
    const view = render(<Chip />);
    await act(async () => remote.answerAll());
    await waitFor(() => expect(view.getByTestId('chip').textContent).toBe(BROWSE));
    expect(remote.spy).toHaveBeenCalledTimes(1);
  });

  test('publishing the project asks again', async () => {
    const view = render(<Chip />);
    await act(async () => remote.answerAll());
    await waitFor(() => expect(view.getByTestId('chip').textContent).toBe(BROWSE));
    act(() => void projectRemoteMayHaveChanged('p1'));
    await waitFor(() => expect(remote.spy).toHaveBeenCalledTimes(2));
    await act(async () => remote.answerAll());
  });

  test('mounting another reader after a failure does not retry until invalidated', async () => {
    remote.spy.mockImplementation(() => errAsync(internal('runner offline')));
    render(<Chip />);
    await waitFor(() => expect(remote.spy).toHaveBeenCalledTimes(1));

    // A second chip mounting must not re-fire the failed lookup.
    render(<Chip />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(remote.spy).toHaveBeenCalledTimes(1);

    // Explicit invalidation still retries.
    act(() => void projectRemoteMayHaveChanged('p1'));
    await waitFor(() => expect(remote.spy).toHaveBeenCalledTimes(2));
  });
});
