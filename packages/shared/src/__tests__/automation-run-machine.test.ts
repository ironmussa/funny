import { describe, expect, test } from 'bun:test';

import {
  AUTOMATION_RUN_WRITTEN_FROM,
  type AutomationRunState,
  OPEN_AUTOMATION_RUN_STATES,
} from '../automation-run-machine.js';

describe('automation run machine', () => {
  const table: [to: AutomationRunState, from: AutomationRunState[]][] = [
    ['checking', []],
    ['running', ['checking', 'failed', 'opening']],
    ['opening', ['failed', 'running']],
    ['completed', ['checking', 'opening', 'running']],
    ['failed', ['checking', 'opening', 'running']],
  ];
  for (const [to, from] of table) {
    test(`${to} is written only from: ${from.join(', ') || 'nothing'}`, () => {
      expect([...AUTOMATION_RUN_WRITTEN_FROM[to]].sort()).toEqual(from);
    });
  }

  test('an ended run is not open', () => {
    expect(OPEN_AUTOMATION_RUN_STATES).toEqual(['checking', 'running', 'opening']);
  });
});
