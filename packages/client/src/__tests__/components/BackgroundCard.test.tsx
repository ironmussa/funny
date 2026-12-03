import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { JsonObject } from '@funny/shared/json';
import { fireEvent, screen } from '@testing-library/react';
import { err } from 'neverthrow';

import { BackgroundCard } from '@/components/tool-cards/BackgroundCard';
import { jobOutput } from '@/components/tool-cards/job-output';

import { renderWithProviders } from '../helpers/render';

const apiMock = (() => ({ readFile: vi.fn() }))();
mock.module('@/lib/api', () => ({ api: apiMock }));

const PATH = '/tmp/funny-u1/checks/run1.json';
const CHECK_SUMMARY = [
  'lint FAILED (exit 1, 1.0s)',
  '$ bun run lint  (in /repo)',
  '✗ oxlint: 1 errors, 0 warnings',
  'error src/a.ts:3:5 nope',
  `progressPath: ${PATH}`,
].join('\n');

/** The whole message the runtime wrote for the agent (what older cards stored). */
const completionMessage = (tail: string) =>
  `⚙️ Background "check lint" exited with code 1.\n\n` +
  `Command: 'bun' 'run-cli.ts' '/tmp/run1.plan.json'\n\n` +
  `Last output:\n${tail}\n\n` +
  `Re-check and continue, or conclude.`;

const job = (label: string, command: string): JsonObject => ({
  jobId: 'job-1',
  label,
  command,
  cwd: '/repo',
  status: 'failed',
  exitCode: 1,
});

const renderCard = (parsed: JsonObject, output: string) => {
  renderWithProviders(<BackgroundCard parsed={parsed} output={output} displayTime={null} />);
  fireEvent.click(screen.getByTestId('background-card-toggle'));
};

beforeEach(() => {
  apiMock.readFile.mockReset();
  // The progress file is gone: the check shows its summary.
  apiMock.readFile.mockResolvedValue(err(new Error('ENOENT')));
});

describe('jobOutput', () => {
  test("takes the log tail out of the agent's completion message", () => {
    expect(jobOutput(completionMessage('line 1\nline 2'))).toBe('line 1\nline 2');
  });

  test('keeps an output that is already the log tail', () => {
    expect(jobOutput('line 1\nline 2')).toBe('line 1\nline 2');
  });
});

describe('BackgroundCard', () => {
  test('a job shows its own output, not the message written for the agent', () => {
    renderCard(job('deploy', 'bun deploy.ts'), completionMessage('deployed 3 services'));
    const card = document.body.textContent ?? '';
    expect(card).toContain('deployed 3 services');
    expect(card).not.toContain('Re-check and continue');
    expect(card).not.toContain('Last output:');
  });

  test('a check job shows the command it ran and its result, not the run-cli wrapper', async () => {
    renderCard(job('check lint', "'bun' 'run-cli.ts' '/tmp/run1.plan.json'"), CHECK_SUMMARY);
    expect(screen.getByTestId('check-run-command').textContent).toBe('$ bun run lint');
    expect((await screen.findByTestId('check-run-summary')).textContent).toContain(
      'error src/a.ts:3:5 nope',
    );
    expect(document.body.textContent).not.toContain('run-cli.ts');
  });

  test('a check job saved with the whole completion message shows the same', async () => {
    renderCard(
      job('check lint', "'bun' 'run-cli.ts' '/tmp/run1.plan.json'"),
      completionMessage(CHECK_SUMMARY),
    );
    expect(screen.getByTestId('check-run-command').textContent).toBe('$ bun run lint');
    expect(await screen.findByTestId('check-run-summary')).toBeTruthy();
  });
});
