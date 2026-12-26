/** Where an automation runs: the field, what it says, and what is saved. */
import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { defaultForm } from '@/components/automation-settings/automation-form';
import {
  formFromAutomation,
  formFromRepoAutomation,
  isFormComplete,
} from '@/components/automation-settings/automation-save';
import { PlaceField } from '@/components/automation-settings/PlaceField';

import { buildAutomation } from '../helpers/builders-lib';

const show = (props: Partial<Parameters<typeof PlaceField>[0]>) =>
  render(
    <PlaceField
      runsIn="sandbox"
      provider="claude"
      hasCheck={false}
      onChange={() => {}}
      {...props}
    />,
  );

describe('PlaceField', () => {
  test('a sandbox says what it costs, and with a check where a trial runs', () => {
    const { unmount } = show({});
    expect(screen.getByTestId('automation-form-runs-in')).toHaveTextContent('Sandbox');
    const hint = () => screen.getByTestId('automation-runs-in-hint');
    expect(hint()).toHaveTextContent('You pay for it on every run');
    expect(hint()).not.toHaveTextContent('Try the check');
    unmount();
    show({ hasCheck: true });
    expect(hint()).toHaveTextContent('still runs on your machine');
  });

  test('a worktree costs nothing', () => {
    show({ runsIn: 'worktree', hasCheck: true });
    expect(screen.getByTestId('automation-runs-in-hint')).not.toHaveTextContent('pay');
  });

  test('a provider that sandboxes cannot run keeps the form from being saved', () => {
    show({ provider: 'codex' });
    expect(screen.getByTestId('automation-runs-in-problem')).toBeInTheDocument();
    const form = { ...defaultForm, name: 'n', prompt: 'p', runsIn: 'sandbox' as const };
    expect(isFormComplete(form)).toBe(true);
    expect(isFormComplete({ ...form, provider: 'codex' })).toBe(false);
  });
});

test('the place is kept when an automation is edited or copied', () => {
  const saved = buildAutomation({ id: 'a1', runsIn: 'sandbox' });
  expect(formFromAutomation(saved).runsIn).toBe('sandbox');
  const defined = { id: 'x', name: 'X', prompt: 'p', schedule: '0 9 * * *' };
  expect(formFromRepoAutomation({ ...defined, runs_in: 'sandbox' }).runsIn).toBe('sandbox');
  expect(formFromRepoAutomation(defined).runsIn).toBe('worktree');
});
