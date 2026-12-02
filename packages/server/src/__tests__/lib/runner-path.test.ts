import { describe, expect, test } from 'bun:test';

import { normalizeRunnerPath } from '../../lib/runner-path.js';

// The runner's OS is not the server's: each path is read in its own flavor,
// whatever OS runs this test.
describe('normalizeRunnerPath', () => {
  test('keeps a POSIX runner path POSIX', () => {
    expect(normalizeRunnerPath('/home/alice/work/../repo')).toBe('/home/alice/repo');
  });

  test('keeps a Windows runner path Windows', () => {
    expect(normalizeRunnerPath('C:/Users/alice/repo')).toBe('C:\\Users\\alice\\repo');
    expect(normalizeRunnerPath('C:\\Users\\alice\\x\\..\\repo')).toBe('C:\\Users\\alice\\repo');
    expect(normalizeRunnerPath('\\\\server\\share\\repo')).toBe('\\\\server\\share\\repo');
  });

  test('refuses a relative path', () => {
    expect(normalizeRunnerPath('repo')).toBeNull();
    expect(normalizeRunnerPath('../repo')).toBeNull();
    expect(normalizeRunnerPath('C:repo')).toBeNull();
  });
});
