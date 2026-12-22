import { afterEach, describe, expect, test } from 'bun:test';
/**
 * sandbox-git-credential-broker: a sandbox runner gets no GitHub token, so
 * `gitRemote` must then add no credential of its own and leave git to the
 * checkout's credential helper (the broker's), instead of shadowing it.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { cloneAuthEnv } from '../git/clone.js';
import { gitRemote } from '../git/index.js';
import { executeSync } from '../git/process.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function repoWithCredentialHelper(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-git-remote-cred-'));
  dirs.push(dir);
  executeSync('git', ['init', '-q'], { cwd: dir });
  executeSync('git', ['config', 'credential.helper', 'broker-helper'], { cwd: dir });
  return dir;
}

const config = async (dir: string, key: string, githubToken?: string) => {
  const result = await gitRemote(
    ['config', '--get-all', key],
    dir,
    githubToken ? { githubToken } : undefined,
  );
  return result.isOk() ? result.value.trim() : null;
};

describe('gitRemote credentials', () => {
  test('without a token it adds no auth header and keeps the checkout credential helper', async () => {
    const dir = repoWithCredentialHelper();
    expect(await config(dir, 'http.extraHeader')).toBeNull();
    const helper = await gitRemote(['config', '--local', '--get-all', 'credential.helper'], dir);
    expect(helper.isOk() && helper.value.trim()).toBe('broker-helper');
  });

  test('with a token it adds the auth header for github.com only', async () => {
    const dir = repoWithCredentialHelper();
    expect(await config(dir, 'http.https://github.com/.extraHeader', 'ghp_test')).toContain(
      'Authorization: Basic',
    );
    expect(await config(dir, 'http.extraHeader', 'ghp_test')).toBeNull();
  });

  test('a www.github.com remote is asked at the origin that gets the token', async () => {
    const dir = repoWithCredentialHelper();
    const url = 'https://www.github.com/acme/app.git';
    executeSync('git', ['remote', 'add', 'origin', url], { cwd: dir });
    const asked = await gitRemote(['remote', 'get-url', 'origin'], dir, { githubToken: 'ghp_x' });
    expect(asked._unsafeUnwrap()).toBe('https://github.com/acme/app.git');
    expect(cloneAuthEnv(url, 'ghp_x').GIT_CONFIG_VALUE_0).toContain('Basic');
    expect(cloneAuthEnv('https://www.github.com.evil/a', 'ghp_x').GIT_CONFIG_COUNT).toBeUndefined();
  });

  test('another host never gets the token, even when it asks for credentials', async () => {
    const seen: (string | null)[] = [];
    const host = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        seen.push(request.headers.get('authorization'));
        return new Response('', {
          status: 401,
          headers: { 'WWW-Authenticate': 'Basic realm="x"' },
        });
      },
    });
    try {
      const dir = repoWithCredentialHelper();
      executeSync('git', ['config', '--unset', 'credential.helper'], { cwd: dir });
      executeSync('git', ['remote', 'add', 'origin', `http://127.0.0.1:${host.port}/a/b.git`], {
        cwd: dir,
      });
      const fetched = await gitRemote(['fetch', 'origin'], dir, { githubToken: 'ghp_test' });
      expect(fetched.isErr()).toBe(true);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((header) => header === null)).toBe(true);
    } finally {
      await host.stop(true);
    }
  });
});
