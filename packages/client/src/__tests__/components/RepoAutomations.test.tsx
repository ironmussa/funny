/** The automations a repository defines: who has them on, what is approved, and saving one. */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import type { Automation } from '@funny/shared';
import type { RepoAutomation } from '@funny/shared/contracts/automations';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { MemoryRouter } from 'react-router-dom';

import type { AutomationStatus } from '@/components/automation-settings/automation-filter';
import { formFromRepoAutomation } from '@/components/automation-settings/automation-save';
import { AutomationRow } from '@/components/automation-settings/AutomationRow';
import { RepoAutomations } from '@/components/automation-settings/RepoAutomations';
import {
  SaveToRepositoryDialog,
  suggestedId,
} from '@/components/automation-settings/SaveToRepositoryDialog';
import { AutomationSettings } from '@/components/AutomationSettings';
import { TooltipProvider } from '@/components/ui/tooltip';
import { seedAutomations } from '@/data/automations/testing';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { automationsApi } from '@/lib/api/automations';
import { useUIStore } from '@/stores/ui-store';

import { buildAutomation } from '../helpers/builders-lib';
import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const check = { command: 'bunx knip', findings_exit_codes: [0, 1], timeout_minutes: 5 };
const definition = {
  id: 'dead-code',
  name: 'Dead code',
  prompt: 'Look at it',
  schedule: '0 9 * * *',
  check,
};
const defined = (fields: Partial<RepoAutomation> = {}): RepoAutomation => ({
  id: 'dead-code',
  path: '.funny/automations/dead-code.yaml',
  removed: false,
  definition,
  checkVersion: 'v2',
  enabled: false,
  awaitsApproval: false,
  canTurnOff: false,
  ...fields,
});

const spies: Array<{ mockRestore: () => void }> = [];
beforeEach(() => {
  installTestDataLayer();
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  resetTestDataLayer();
});

const rows = {
  runsAutomationId: null,
  runs: [],
  triggeringIds: new Set<string>(),
  onTrigger: () => {},
  onViewRuns: () => {},
  onOpenThread: () => {},
  onCloseRuns: () => {},
};

/** Opens the menu of a row: what it offers is rendered only then. */
async function openMenu(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
  await screen.findByRole('menu');
}
const toggle = (id: string) => screen.getByTestId(`repo-automation-toggle-${id}`);

async function show(automation: RepoAutomation, onDuplicate = mock()) {
  spies.push(
    spyOn(automationsApi, 'repository').mockReturnValue(
      okAsync({ checkedAt: new Date().toISOString(), automations: [automation] }),
    ),
  );
  render(
    <TooltipProvider>
      <RepoAutomations projectId="p1" automations={[]} rows={rows} onDuplicate={onDuplicate} />
    </TooltipProvider>,
  );
  await screen.findByTestId(`repo-automation-${automation.id}`);
  return onDuplicate;
}

describe('RepoAutomations', () => {
  describe('opened from an activity', () => {
    const mine = { enabled: true, automationId: 'a1', owner: { name: 'Me', isYou: true } };
    const { scrollIntoView } = Element.prototype;
    beforeEach(() => {
      // jsdom has no layout, so no scrollIntoView.
      Element.prototype.scrollIntoView = mock();
    });
    afterEach(() => {
      Element.prototype.scrollIntoView = scrollIntoView;
      useUIStore.getState().closeSettings();
    });

    test('a change that waits for approval opens its review, which closing leaves', async () => {
      const turnOn = spyOn(automationsApi, 'turnOnAutomation');
      spies.push(turnOn);
      useUIStore.getState().openAutomationSettings('p1', { id: 'a1', review: true });
      await show(defined({ ...mine, awaitsApproval: true, approvedCheck: null }));
      expect(await screen.findByTestId('repo-automation-dialog')).toBeTruthy();
      expect(turnOn).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('repo-automation-cancel'));
      await waitFor(() => expect(screen.queryByTestId('repo-automation-dialog')).toBeNull());
    });

    test('one already approved is only marked in the list', async () => {
      useUIStore.getState().openAutomationSettings('p1', { id: 'a1', review: true });
      await show(defined(mine));
      const line = await screen.findByTestId('repo-automation-dead-code');
      expect(line.className).toContain('setting-focus-highlight');
      expect(screen.queryByTestId('repo-automation-dialog')).toBeNull();
    });
  });

  test('one that is off is turned on with the check it shows', async () => {
    const turnOn = spyOn(automationsApi, 'turnOnAutomation').mockReturnValue(
      okAsync(buildAutomation({ id: 'a1', source: 'repo' })),
    );
    spies.push(turnOn);
    await show(defined());
    expect(toggle('dead-code')).not.toBeChecked();
    expect(screen.queryByTestId('repo-automation-state-dead-code')).toBeNull();
    fireEvent.click(toggle('dead-code'));
    expect(screen.getByTestId('repo-automation-check')).toHaveTextContent('bunx knip');
    expect(screen.queryByTestId('repo-automation-check-before')).toBeNull();
    expect(turnOn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('repo-automation-confirm'));
    await waitFor(() => expect(screen.queryByTestId('repo-automation-dialog')).toBeNull());
    expect(turnOn).toHaveBeenCalledWith({ id: 'dead-code', checkVersion: 'v2' });
  });

  test('one that is on is turned off with one click', async () => {
    const turnOff = spyOn(automationsApi, 'turnOffAutomation').mockReturnValue(
      okAsync({ ok: true }),
    );
    spies.push(turnOff);
    await show(
      defined({
        enabled: true,
        owner: { name: 'Me', isYou: true },
        automationId: 'a1',
        canTurnOff: true,
      }),
    );
    expect(toggle('dead-code')).toBeChecked();
    fireEvent.click(toggle('dead-code'));
    await waitFor(() => expect(turnOff).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('repo-automation-dialog')).toBeNull();
    await waitFor(() => expect(toggle('dead-code')).not.toHaveAttribute('data-disabled'));
  });

  test('a changed check is approved beside the one approved before', async () => {
    await show(
      defined({
        enabled: true,
        awaitsApproval: true,
        approvedCheck: { ...check, command: 'bunx knip --old' },
        owner: { name: 'Ana', isYou: true },
        automationId: 'a1',
        canTurnOff: true,
      }),
    );
    fireEvent.click(screen.getByTestId('repo-automation-approve-dead-code'));
    expect(screen.getByTestId('repo-automation-check-before')).toHaveTextContent('--old');
    expect(screen.getByTestId('repo-automation-check')).toHaveTextContent('bunx knip');
  });

  test('a new place is approved beside the one approved before, with what it costs', async () => {
    await show(
      defined({
        definition: { ...definition, runs_in: 'sandbox' },
        enabled: true,
        awaitsApproval: true,
        approvedCheck: check,
        approvedPlace: 'worktree',
        owner: { name: 'Ana', isYou: true },
        automationId: 'a1',
        canTurnOff: true,
      }),
    );
    fireEvent.click(screen.getByTestId('repo-automation-approve-dead-code'));
    const place = screen.getByTestId('repo-automation-place');
    expect(place).toHaveTextContent('Sandbox');
    expect(place).toHaveTextContent('Worktree');
    expect(place.parentElement).toHaveTextContent('You pay for it on every run');
  });

  test("another member's is shown with their name and cannot be turned on", async () => {
    await show(defined({ enabled: true, owner: { name: 'Ana', isYou: false } }));
    expect(screen.getByTestId('repo-automation-state-dead-code')).toHaveTextContent('Ana');
    expect(toggle('dead-code')).toBeChecked();
    expect(toggle('dead-code')).toHaveAttribute('data-disabled');
  });

  test('a file that is not valid says why, and one that is gone cannot be turned on', async () => {
    await show(defined({ removed: true, error: 'schedule: not a cron' }));
    expect(screen.getByTestId('repo-automation-error-dead-code')).toHaveTextContent('not a cron');
    expect(screen.getByTestId('repo-automation-state-dead-code')).toHaveTextContent('removed');
    expect(toggle('dead-code')).toHaveAttribute('data-disabled');
  });

  test('one whose file is gone but is still on can be turned off', async () => {
    const turnOff = spyOn(automationsApi, 'turnOffAutomation').mockReturnValue(
      okAsync({ ok: true }),
    );
    spies.push(turnOff);
    await show(defined({ removed: true, enabled: true, automationId: 'a1', canTurnOff: true }));
    expect(toggle('dead-code')).toBeChecked();
    fireEvent.click(toggle('dead-code'));
    await waitFor(() => expect(turnOff).toHaveBeenCalledTimes(1));
  });

  test('a copy opens with the fields of the definition, never one that uses a skill', async () => {
    const onDuplicate = await show(defined());
    await openMenu('repo-automation-menu-dead-code');
    fireEvent.click(screen.getByTestId('repo-automation-duplicate-dead-code'));
    expect(onDuplicate).toHaveBeenCalledWith(expect.objectContaining({ id: 'dead-code' }));
    expect(formFromRepoAutomation(definition)).toMatchObject({
      name: 'Dead code',
      prompt: 'Look at it',
      schedule: '0 9 * * *',
      check: { command: 'bunx knip', exitCodes: '0, 1', timeoutMinutes: '5' },
    });
  });

  test('one that uses a skill offers no copy', async () => {
    const url = 'https://github.com/acme/app/blob/master/dead-code.yaml';
    await show(defined({ url, definition: { ...definition, skill: 'skills/dead-code' } }));
    await openMenu('repo-automation-menu-dead-code');
    expect(screen.getByTestId('repo-automation-file-dead-code')).toBeInTheDocument();
    expect(screen.queryByTestId('repo-automation-duplicate-dead-code')).toBeNull();
  });
});

describe('the automations of a project', () => {
  const mine = [
    buildAutomation({ id: 'a1', name: 'Dead code', source: 'repo' }),
    buildAutomation({ id: 'a2', name: 'Made in funny' }),
  ];
  const on = defined({
    enabled: true,
    owner: { name: 'Ana', isYou: true },
    automationId: 'a1',
    canTurnOff: true,
  });

  function showProject(repository: ReturnType<typeof automationsApi.repository>) {
    seedAutomations({ automations: mine });
    spies.push(
      spyOn(automationsApi, 'listAutomations').mockReturnValue(okAsync(mine)),
      spyOn(automationsApi, 'listAutomationRuns').mockReturnValue(okAsync([])),
      spyOn(automationsApi, 'repository').mockReturnValue(repository),
    );
    render(
      <MemoryRouter>
        <TooltipProvider>
          <AutomationSettings projectId="p1" />
        </TooltipProvider>
      </MemoryRouter>,
    );
  }

  test('one of the repository that is on is listed once, with its runs', async () => {
    const trigger = spyOn(automationsApi, 'triggerAutomation').mockReturnValue(
      okAsync({ ok: true, runId: 'r1' }),
    );
    spies.push(trigger);
    showProject(okAsync({ checkedAt: new Date().toISOString(), automations: [on] }));
    const row = await screen.findByTestId('repo-automation-dead-code');
    expect(screen.getAllByText('Dead code')).toHaveLength(1);
    expect(row).toHaveTextContent('Dead code');
    expect(screen.getByText('Made in funny')).toBeInTheDocument();
    fireEvent.click(within(row).getByTestId('automation-run-a1'));
    await waitFor(() => expect(trigger).toHaveBeenCalledWith('a1'));
    fireEvent.click(within(row).getByTestId('automation-history-a1'));
    expect(await screen.findByText('No runs yet.')).toBeInTheDocument();
  });

  test('one whose check waits for approval keeps its history and cannot run', async () => {
    showProject(okAsync({ automations: [{ ...on, awaitsApproval: true, approvedCheck: null }] }));
    await screen.findByTestId('repo-automation-dead-code');
    expect(screen.getByTestId('automation-history-a1')).toBeInTheDocument();
    expect(screen.queryByTestId('automation-run-a1')).toBeNull();
  });

  test('they stay in the first list when the repository cannot be read', async () => {
    showProject(errAsync({ type: 'BAD_REQUEST', message: 'no' }));
    expect(await screen.findByTestId('automation-repo-badge-a1')).toBeInTheDocument();
  });
});

describe('the automations of every project', () => {
  const mine = [
    buildAutomation({ id: 'a1', name: 'Dead code', source: 'repo' }),
    buildAutomation({ id: 'a2', name: 'Made in funny' }),
    buildAutomation({ id: 'a3', name: 'Paused one', enabled: false }),
  ];
  const on = defined({ enabled: true, owner: { name: 'Ana', isYou: true }, automationId: 'a1' });
  const off = defined({
    id: 'old-duplicates',
    definition: { ...definition, id: 'old-duplicates', name: 'Old duplicates' },
  });

  const list = (status: AutomationStatus) => (
    <MemoryRouter>
      <TooltipProvider>
        <AutomationSettings allProjects status={status} />
      </TooltipProvider>
    </MemoryRouter>
  );

  test('the ones of a repository that are off are listed, and the status narrows them', async () => {
    seedProjects([buildProject({ id: 'p1', name: 'funny' })]);
    seedAutomations({ automations: mine });
    spies.push(
      spyOn(automationsApi, 'listAutomations').mockReturnValue(okAsync(mine)),
      spyOn(automationsApi, 'repository').mockReturnValue(okAsync({ automations: [on, off] })),
    );
    const { rerender } = render(list('all'));
    expect(await screen.findByText('Old duplicates')).toBeInTheDocument();
    expect(screen.getAllByText('Dead code')).toHaveLength(1);
    expect(screen.getByTestId('automation-toggle-a3')).not.toBeChecked();
    expect(screen.getByTestId('automation-toggle-a2')).toBeChecked();

    rerender(list('off'));
    expect(screen.queryByText('Dead code')).toBeNull();
    expect(screen.queryByText('Made in funny')).toBeNull();
    expect(screen.getByText('Paused one')).toBeInTheDocument();
    expect(toggle('old-duplicates')).toBeInTheDocument();

    rerender(list('on'));
    expect(screen.queryByText('Old duplicates')).toBeNull();
    expect(screen.queryByText('Paused one')).toBeNull();
    expect(screen.getByText('Dead code')).toBeInTheDocument();
    expect(screen.getByText('Made in funny')).toBeInTheDocument();
  });
});

describe('the row of an automation', () => {
  function showRow(a: Automation) {
    const noop = () => {};
    render(
      <TooltipProvider>
        <AutomationRow
          a={a}
          runsOpen={false}
          runs={[]}
          onTrigger={noop}
          onToggleEnabled={noop}
          onViewRuns={noop}
          onEdit={noop}
          onDelete={noop}
          onOpenThread={noop}
          onCloseRuns={noop}
        />
      </TooltipProvider>,
    );
  }

  test('one of the repository is not edited or saved here', () => {
    showRow(buildAutomation({ id: 'a1', source: 'repo' }));
    expect(screen.getByTestId('automation-repo-badge-a1')).toBeInTheDocument();
    expect(screen.queryByTestId('automation-menu-a1')).toBeNull();
  });

  test('one made in funny can be saved, and links its open pull request', async () => {
    const url = 'https://github.com/acme/app/pull/1';
    showRow(buildAutomation({ id: 'a1', pendingPullRequest: url }));
    expect(screen.getByTestId('automation-pull-request-a1')).toHaveAttribute('href', url);
    await openMenu('automation-menu-a1');
    expect(screen.getByTestId('automation-save-to-repository-a1')).toBeInTheDocument();
  });
});

describe('SaveToRepositoryDialog', () => {
  test('a name suggests its identifier', () => {
    expect(suggestedId('  Código muerto (semanal) ')).toBe('codigo-muerto-semanal');
  });

  test('it saves a valid identifier, and stays open when refused', async () => {
    const save = spyOn(automationsApi, 'saveToRepository').mockReturnValue(
      errAsync({ type: 'CONFLICT', message: 'taken' }),
    );
    spies.push(save);
    const onClose = mock();
    render(
      <SaveToRepositoryDialog
        automation={buildAutomation({ id: 'a1', name: 'Dead code' })}
        onClose={onClose}
      />,
    );
    const input = screen.getByTestId('automation-save-id');
    const confirm = screen.getByTestId('automation-save-confirm');
    fireEvent.change(input, { target: { value: 'No Good' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(input, { target: { value: 'dead-code' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm).not.toBeDisabled());
    expect(save).toHaveBeenCalledWith({ id: 'a1', definitionId: 'dead-code' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
