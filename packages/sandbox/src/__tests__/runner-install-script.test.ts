import { describe, expect, test } from 'bun:test';

import type { RunnerBuild } from '../runner-build.js';
import { RUNNER_INSTALL_SCRIPT, runnerInstallEnv } from '../runner-install-script.js';

const build: RunnerBuild = {
  commit: 'a'.repeat(40),
  version: 'aaaaaaa',
  repoUrl: 'https://github.com/ironmussa/funny.git',
};

describe('runnerInstallEnv', () => {
  test('passes the repository and commit, in that order', () => {
    expect(Object.entries(runnerInstallEnv(build))).toEqual([
      ['FUNNY_REPO_URL', build.repoUrl],
      ['FUNNY_COMMIT', build.commit],
    ]);
  });

  test('asks for the native build and the browser preinstall last, only for a template', () => {
    expect(Object.entries(runnerInstallEnv(build, { buildNative: true }))).toEqual([
      ['FUNNY_REPO_URL', build.repoUrl],
      ['FUNNY_COMMIT', build.commit],
      ['FUNNY_BUILD_NATIVE', '1'],
      ['FUNNY_PREINSTALL_BROWSER', '1'],
    ]);
    const onTheFly = runnerInstallEnv(build, { buildNative: false });
    expect(onTheFly).not.toHaveProperty('FUNNY_BUILD_NATIVE');
    expect(onTheFly).not.toHaveProperty('FUNNY_PREINSTALL_BROWSER');
  });
});

describe('the pinned Claude Code in a sandbox (claude-cli-from-host)', () => {
  const script = RUNNER_INSTALL_SCRIPT;
  const step = script.indexOf('scripts/install-claude-code.sh');

  test('is installed after the dependencies, into the build output', () => {
    expect(step).toBeGreaterThan(script.indexOf('bun install --frozen-lockfile'));
    expect(script).toContain(
      'CLAUDE_PREFIX="$INSTALL_DIR/packages/runtime/dist/tools/claude-code"',
    );
  });

  test('is bounded by a timeout and never fatal', () => {
    const line = script.split('\n').find((l) => l.includes('scripts/install-claude-code.sh'))!;
    expect(line).toMatch(/^if timeout \d+ sh scripts\/install-claude-code\.sh "\$CLAUDE_PREFIX"/);
    expect(script).toContain('echo "Claude Code install failed');
  });

  test('the runner service uses that install only when it succeeded', () => {
    expect(script).toContain(
      'CLAUDE_ENV_LINE="Environment=CLAUDE_BINARY_PATH=$CLAUDE_PREFIX/node_modules/.bin/claude"',
    );
    expect(script).toContain('CLAUDE_ENV_LINE=""');
    // The unit carries the line (empty after a failed install).
    const unit = script.slice(script.indexOf('<<UNIT'), script.indexOf('\nUNIT\n'));
    expect(unit).toContain('\n$CLAUDE_ENV_LINE\n');
  });

  test('the script is valid bash', () => {
    const check = Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(script) });
    expect(check.exitCode).toBe(0);
  });
});
