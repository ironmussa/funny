import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
/**
 * What `createPR` asks `gh` for: a fake `gh` first in PATH answers with the
 * arguments it got, so no module is mocked.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { createPR } from '../git/remote.js';

const binDir = mkdtempSync(join(tmpdir(), 'funny-fake-gh-'));
const originalPath = process.env.PATH;

beforeAll(() => {
  const gh = join(binDir, 'gh');
  writeFileSync(gh, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  chmodSync(gh, 0o755);
  process.env.PATH = `${binDir}${delimiter}${originalPath ?? ''}`;
});

afterAll(() => {
  process.env.PATH = originalPath;
  rmSync(binDir, { recursive: true, force: true });
});

async function argsOf(...rest: [string?, undefined?, { draft?: boolean }?]): Promise<string[]> {
  const result = await createPR(binDir, 'Title', 'Body', ...rest);
  return result._unsafeUnwrap().split('\n');
}

describe.skipIf(process.platform === 'win32')('createPR', () => {
  test('sends neither a base nor a draft flag when none is asked for', async () => {
    expect(await argsOf()).toEqual(['pr', 'create', '--title', 'Title', '--body', 'Body']);
  });

  test('sends the base and the draft flag when they are set', async () => {
    const args = await argsOf('develop', undefined, { draft: true });
    expect(args.slice(6)).toEqual(['--base', 'develop', '--draft']);
  });

  test('draft: false is a regular pull request', async () => {
    expect(await argsOf('develop', undefined, { draft: false })).not.toContain('--draft');
  });
});
