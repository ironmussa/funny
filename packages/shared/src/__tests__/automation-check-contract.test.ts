import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { automationCheck, createAutomationBody } from '../contracts/automations.js';

describe('automationCheck', () => {
  test('a command alone takes the defaults', () => {
    expect(automationCheck.parse({ command: ' fallow dead-code ' })).toEqual({
      command: 'fallow dead-code',
      findings_exit_codes: [0],
      timeout_minutes: 10,
    });
  });

  const refused: [what: string, check: object][] = [
    ['no command', {}],
    ['a blank command', { command: '  ' }],
    ['a command longer than 4,000 characters', { command: 'x'.repeat(4_001) }],
    ['no good exit code', { command: 'x', findings_exit_codes: [] }],
    ['an exit code out of range', { command: 'x', findings_exit_codes: [256] }],
    ['no time', { command: 'x', timeout_minutes: 0 }],
    ['more than an hour', { command: 'x', timeout_minutes: 61 }],
    ['an unknown field', { command: 'x', shell: 'zsh' }],
  ];
  for (const [what, check] of refused) {
    test(`refuses ${what}`, () => {
      expect(automationCheck.safeParse(check).success).toBe(false);
    });
  }

  test('the documented check is valid', () => {
    const page = readFileSync(
      join(import.meta.dir, '../../../../openwiki/architecture/pipelines-and-automation.md'),
      'utf8',
    );
    const example = /```json automation-check\n([\s\S]*?)```/.exec(page)?.[1] ?? '';
    expect(automationCheck.safeParse(JSON.parse(example)).success).toBe(true);
  });

  test('an automation may have none', () => {
    const body = { projectId: 'p', name: 'n', prompt: 'p', schedule: '0 3 * * *' };
    expect(createAutomationBody.parse(body).check).toBeUndefined();
  });
});
