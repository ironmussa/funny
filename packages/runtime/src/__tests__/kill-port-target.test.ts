// Regression: the runner's kill-port freed `PORT`, which in the dev `.env`
// is the SERVER's port, so starting or reloading the runner killed the server.
import { describe, expect, test } from 'bun:test';

import { DEFAULT_RUNNER_PORT, killPortTarget } from '../kill-port-target.js';

const argv = ['bun', 'src/index.ts'];

describe('killPortTarget', () => {
  test('never frees the server PORT', () => {
    expect(killPortTarget(argv, { PORT: '5002' })).toBe(DEFAULT_RUNNER_PORT);
    expect(killPortTarget(argv, { PORT: '5002', RUNNER_PORT: '4100' })).toBe(4100);
  });

  test('defaults to the runner port', () => {
    expect(killPortTarget(argv, {})).toBe(DEFAULT_RUNNER_PORT);
  });

  test('an explicit argument wins', () => {
    expect(killPortTarget(['bun', 'src/kill-port.ts', '3008'], { RUNNER_PORT: '4100' })).toBe(3008);
  });
});
