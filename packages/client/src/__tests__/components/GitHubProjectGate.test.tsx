import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, render, screen } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { GitHubProjectGate } from '@/components/GitHubProjectGate';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { unmockedExport } from '../helpers/unmocked-export';

const state = (() => ({ projectId: 'one', remote: vi.fn() }))();
mock.module('@/lib/api/git', () => ({ gitApi: { projectGetRemoteUrl: state.remote } }));
mock.module('@/stores/project-store', () => ({
  useProjectStore: (selector: (value: { selectedProjectId: string }) => unknown) =>
    selector({ selectedProjectId: state.projectId }),
}));
mock.module('@/stores/thread-context', () => ({
  useThreadProjectId: () => null,
  ThreadProvider: unmockedExport,
  useThreadId: unmockedExport,
  useOptionalThreadId: unmockedExport,
  useThreadSelector: unmockedExport,
  useThreadStatus: unmockedExport,
  useOptionalThreadProjectId: unmockedExport,
  useThreadWorktreePath: unmockedExport,
  useThreadWorkspacePath: unmockedExport,
  useThreadBranch: unmockedExport,
  useThreadMessages: unmockedExport,
  useThreadEvents: unmockedExport,
  useCompactionEvents: unmockedExport,
  useThreadCore: unmockedExport,
  useActiveThreadView: unmockedExport,
  useThreadViewById: unmockedExport,
  useThreadViewSelect: unmockedExport,
  getThreadById: unmockedExport,
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

describe('GitHub project remote check', () => {
  beforeEach(() => {
    state.projectId = 'one';
    state.remote.mockReset();
    installTestDataLayer();
  });
  afterEach(resetTestDataLayer);

  test('does not query a hidden tab', () => {
    render(
      <GitHubProjectGate visible={false}>
        <div>GitHub data</div>
      </GitHubProjectGate>,
    );
    expect(state.remote).not.toHaveBeenCalled();
    expect(screen.queryByText('GitHub data')).not.toBeInTheDocument();
  });

  test('keeps query children unmounted without a remote', async () => {
    state.remote.mockReturnValue(okAsync({ remoteUrl: null }));
    const query = vi.fn();
    function Queries() {
      query();
      return <div>GitHub data</div>;
    }
    render(
      <GitHubProjectGate visible>
        <Queries />
      </GitHubProjectGate>,
    );
    expect(await screen.findByTestId('github-remote-unavailable')).toHaveTextContent(
      'no GitHub remote',
    );
    expect(query).not.toHaveBeenCalled();
  });

  test('shows a real lookup failure separately from missing configuration', async () => {
    state.remote.mockReturnValue(errAsync({ message: 'Runner unavailable' }));
    render(
      <GitHubProjectGate visible>
        <div>GitHub data</div>
      </GitHubProjectGate>,
    );
    expect(await screen.findByTestId('github-remote-unavailable')).toHaveTextContent(
      'Runner unavailable',
    );
    expect(screen.queryByText('GitHub data')).not.toBeInTheDocument();
  });

  test('ignores the late answer about the project shown before', async () => {
    let resolve!: (value: { remoteUrl: string | null }) => void;
    state.remote.mockReturnValueOnce(
      ResultAsync.fromPromise(
        new Promise<{ remoteUrl: string | null }>((done) => {
          resolve = done;
        }),
        () => ({ message: 'failed' }),
      ),
    );
    const view = render(
      <GitHubProjectGate visible>
        <div>GitHub data</div>
      </GitHubProjectGate>,
    );
    state.projectId = 'two';
    state.remote.mockReturnValue(okAsync({ remoteUrl: null }));
    view.rerender(
      <GitHubProjectGate visible>
        <div>GitHub data</div>
      </GitHubProjectGate>,
    );
    await screen.findByTestId('github-remote-unavailable');
    await act(async () => resolve({ remoteUrl: 'https://github.com/acme/repo' }));
    expect(screen.queryByText('GitHub data')).not.toBeInTheDocument();
  });

  test('checks again when asked, and every open tool takes the answer', async () => {
    state.remote.mockReturnValueOnce(errAsync({ message: 'Runner unavailable' }));
    render(
      <>
        <GitHubProjectGate visible>
          <div>Issues</div>
        </GitHubProjectGate>
        <GitHubProjectGate visible>
          <div>Pull requests</div>
        </GitHubProjectGate>
      </>,
    );
    const [again] = await screen.findAllByTestId('github-remote-check-again');
    state.remote.mockReturnValue(okAsync({ remoteUrl: 'https://github.com/acme/repo' }));
    act(() => again.click());
    expect(await screen.findByText('Issues')).toBeInTheDocument();
    expect(await screen.findByText('Pull requests')).toBeInTheDocument();
    expect(state.remote).toHaveBeenCalledTimes(2);
  });
});
