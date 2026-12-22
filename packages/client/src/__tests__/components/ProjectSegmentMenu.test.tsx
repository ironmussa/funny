import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { ProjectSegmentMenu } from '@/components/thread/ProjectSegmentMenu';
import { ThreadPowerline } from '@/components/ThreadPowerline';
import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread } from '@/data/threads/testing';
import { api } from '@/lib/api';
import { gitApi } from '@/lib/api/git';

import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const spies: { mockRestore: () => void }[] = [];
// The remote is a cached query: each test asks again.
beforeEach(() => {
  replaceDataLayer(createDataLayer({ userId: null }));
});
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore();
});

function withRemote(remoteUrl: string | null) {
  spies.push(spyOn(gitApi, 'projectGetRemoteUrl').mockReturnValue(okAsync({ remoteUrl }) as never));
}

function renderPowerline() {
  renderWithProviders(
    <ThreadPowerline
      thread={buildThread({ id: 't-1', projectId: 'p-1', branch: 'main' })}
      projectName="GZ-10-26"
      projectTooltip="/repos/gz"
      renderProjectMenu={(trigger) => (
        <ProjectSegmentMenu trigger={trigger} projectId="p-1" projectPath="/repos/gz" />
      )}
      data-testid="prompt-powerline"
    />,
  );
}

async function openProjectMenu() {
  await act(async () => {
    fireEvent.click(screen.getByTestId('powerline-segment-project'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('the powerline project segment menu', () => {
  test('opens the project folder', async () => {
    withRemote(null);
    const open = spyOn(api, 'openDirectory').mockReturnValue(okAsync({ ok: true }) as never);
    spies.push(open);
    renderPowerline();

    await openProjectMenu();
    await act(async () => {
      fireEvent.click(screen.getByTestId('powerline-project-open-folder'));
    });

    expect(open).toHaveBeenCalledWith({ path: '/repos/gz' });
  });

  test('opens the repository on GitHub from its origin remote', async () => {
    withRemote('git@github.com:acme/gz.git');
    const windowOpen = spyOn(window, 'open').mockReturnValue(null);
    spies.push(windowOpen);
    renderPowerline();

    await openProjectMenu();
    await waitFor(() =>
      expect(screen.getByTestId('powerline-project-open-github')).not.toHaveAttribute(
        'data-disabled',
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('powerline-project-open-github'));
    });

    expect(windowOpen).toHaveBeenCalledWith(
      'https://github.com/acme/gz',
      '_blank',
      'noopener,noreferrer',
    );
  });

  test('offers no GitHub link for a project without a GitHub remote', async () => {
    withRemote(null);
    renderPowerline();

    await openProjectMenu();

    expect(screen.getByTestId('powerline-project-open-github')).toHaveAttribute('data-disabled');
  });
});
