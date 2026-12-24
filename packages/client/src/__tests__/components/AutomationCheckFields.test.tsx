/** The check of an automation: its fields, what they save, and trying it. */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import type { AutomationRun } from '@funny/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { useState } from 'react';

import {
  checkFormOf,
  checkOf,
  defaultCheckForm,
  type CheckForm,
} from '@/components/automation-settings/automation-check-form';
import { defaultForm } from '@/components/automation-settings/automation-form';
import {
  formFromAutomation,
  isFormComplete,
} from '@/components/automation-settings/automation-save';
import { AutomationRow } from '@/components/automation-settings/AutomationRow';
import { CheckFields } from '@/components/automation-settings/CheckFields';
import { automationsApi } from '@/lib/api/automations';

import { buildAutomation } from '../helpers/builders-lib';

const check = { command: 'bunx knip', findings_exit_codes: [0, 1], timeout_minutes: 5 };

describe('the check as typed', () => {
  test('a saved check opens as its fields and saves the same', () => {
    expect(checkOf(checkFormOf(check))).toEqual(check);
    const form = formFromAutomation(buildAutomation({ id: 'a1', check }));
    expect(form.check).toEqual({ command: 'bunx knip', exitCodes: '0, 1', timeoutMinutes: '5' });
  });

  test('an invalid field keeps the form from being saved', () => {
    const complete = (fields: Partial<CheckForm>) =>
      isFormComplete({
        ...defaultForm,
        name: 'n',
        prompt: 'p',
        check: { ...defaultCheckForm, command: 'scan', ...fields },
      });
    expect(complete({})).toBe(true);
    expect(complete({ command: '  ' })).toBe(false);
    expect(complete({ exitCodes: '' })).toBe(false);
    expect(complete({ exitCodes: '0, x' })).toBe(false);
    expect(complete({ timeoutMinutes: '' })).toBe(false);
    expect(complete({ timeoutMinutes: '61' })).toBe(false);
  });
});

describe('CheckFields', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  function Harness({ projectId = 'p1' }: { projectId?: string | null }) {
    const [value, setValue] = useState<CheckForm | null>(null);
    return <CheckFields check={value} projectId={projectId} onChange={setValue} />;
  }
  function typeCheck(command: string) {
    fireEvent.click(screen.getByTestId('automation-check-enabled'));
    fireEvent.change(screen.getByTestId('automation-check-command'), {
      target: { value: command },
    });
  }

  test('trying it shows its findings, and changing it forgets them', async () => {
    const start = spyOn(automationsApi, 'tryCheck').mockReturnValue(okAsync({ jobId: 'j1' }));
    spies.push(
      start,
      spyOn(automationsApi, 'checkTrial').mockReturnValue(
        okAsync({ state: 'done', count: 52, findings: ['a.ts: unused'] }),
      ),
    );
    render(<Harness />);
    expect(screen.queryByTestId('automation-check-command')).toBeNull();
    typeCheck('scan');
    fireEvent.click(screen.getByTestId('automation-check-try'));
    expect(screen.getByTestId('automation-check-try')).toBeDisabled();

    const result = await waitFor(() => screen.getByTestId('automation-check-result'), {
      timeout: 4_000,
    });
    expect(result).toHaveTextContent('52 findings');
    expect(result).toHaveTextContent('a.ts: unused');
    expect(result).toHaveTextContent('and 51 more');
    expect(start).toHaveBeenCalledWith({
      projectId: 'p1',
      check: { command: 'scan', findings_exit_codes: [0], timeout_minutes: 10 },
    });

    fireEvent.change(screen.getByTestId('automation-check-exit-codes'), {
      target: { value: '0, 1' },
    });
    expect(screen.queryByTestId('automation-check-result')).toBeNull();
  });

  test('a check that cannot run says why', async () => {
    spies.push(
      spyOn(automationsApi, 'tryCheck').mockReturnValue(
        errAsync({ type: 'INTERNAL', message: 'The runner is offline' }),
      ),
    );
    render(<Harness />);
    typeCheck('scan');
    fireEvent.click(screen.getByTestId('automation-check-try'));
    expect(await screen.findByTestId('automation-check-failed')).toHaveTextContent(
      'The runner is offline',
    );
  });

  test('it cannot be tried empty, or without a project', () => {
    render(<Harness projectId={null} />);
    typeCheck('');
    expect(screen.getByTestId('automation-check-try')).toBeDisabled();
    fireEvent.change(screen.getByTestId('automation-check-command'), { target: { value: 'scan' } });
    expect(screen.getByTestId('automation-check-try')).toBeDisabled();
  });
});

test('the run history opens a thread only where there is one, and tells why there is none', () => {
  const noop = () => {};
  const run = (id: string, fields: Partial<AutomationRun>): AutomationRun => ({
    id,
    automationId: 'a1',
    status: 'completed',
    triageStatus: 'pending',
    startedAt: '2026-12-01T00:00:00.000Z',
    ...fields,
  });
  render(
    <AutomationRow
      a={buildAutomation({ id: 'a1', check })}
      runsOpen
      runs={[run('r1', { threadId: 't1' }), run('r2', { summary: 'No new findings' })]}
      onTrigger={noop}
      onToggleEnabled={noop}
      onViewRuns={noop}
      onEdit={noop}
      onDelete={noop}
      onOpenThread={noop}
      onCloseRuns={noop}
    />,
  );
  expect(screen.getByTestId('automation-check-badge-a1')).toBeInTheDocument();
  expect(screen.getAllByText('View')).toHaveLength(1);
  expect(screen.getByTestId('automation-run-summary-r2')).toHaveTextContent('No new findings');
});
