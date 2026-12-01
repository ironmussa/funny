import { describe, expect, test } from 'bun:test';
import { delimiter } from 'node:path';

import { shellArgv, withPathPrefix } from '../shell';

describe('shellArgv', () => {
  test('runs the command through Bun Shell with the running Bun binary', () => {
    expect(shellArgv('a && b')).toEqual([process.execPath, 'exec', 'a && b']);
  });

  test('runs a quoted, chained command on every platform', () => {
    const proc = Bun.spawnSync(shellArgv("echo 'it'\\''s' && echo two"));
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString().split(/\r?\n/).filter(Boolean)).toEqual(["it's", 'two']);
  });
});

describe('withPathPrefix', () => {
  test('puts the dirs first, joined with the platform separator', () => {
    expect(withPathPrefix({ PATH: 'sys', HOME: 'h' }, ['a', 'b'])).toEqual({
      HOME: 'h',
      PATH: ['a', 'b', 'sys'].join(delimiter),
    });
  });

  test('folds a Windows-style Path into a single PATH', () => {
    const env = withPathPrefix({ Path: 'sys' }, ['a']);
    expect(env).toEqual({ PATH: ['a', 'sys'].join(delimiter) });
  });

  test('works without an inherited PATH', () => {
    expect(withPathPrefix({}, ['a'])).toEqual({ PATH: 'a' });
  });
});
