import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RunnerBuild } from '../runner-build.js';
import {
  RUNNER_INSTALL_SCRIPT,
  runnerInstallEnv,
  startRunnerCommand,
} from '../runner-install-script.js';
import { WINDOWS_RUNNER_INSTALL_SCRIPT } from '../windows-install-script.js';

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

  test('a commit without the browser engine still installs, only without a browser', () => {
    // Regression: under pipefail the failed import ended the whole install, silently.
    const step = RUNNER_INSTALL_SCRIPT.split('\n').find((line) => line.includes('AB_BIN="$(cd'));
    const run = Bun.spawnSync(
      [
        'bash',
        '-c',
        `set -euo pipefail\nmkdir -p packages/runtime\n${step}\necho "went on:$AB_BIN"`,
      ],
      {
        cwd: mkdtempSync(join(tmpdir(), 'runner-install-')),
        env: { PATH: process.env.PATH, BUN: process.execPath },
      },
    );
    expect(run.stdout.toString()).toBe('went on:\n');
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

test('the dependencies are the ones of the lockfile, or the install fails', () => {
  for (const script of [RUNNER_INSTALL_SCRIPT, WINDOWS_RUNNER_INSTALL_SCRIPT]) {
    const installs = script.split('\n').filter((line) => /^\s*[^#]*\bbun install\b/.test(line));
    expect(installs).toHaveLength(1);
    expect(installs[0]!.match(/bun install/g)).toHaveLength(1);
    expect(installs[0]).toMatch(/^bun install --frozen-lockfile .*exit 1; \}$/);
  }
});

test('the text search engines are installed from the checkout and are never fatal', () => {
  const script = RUNNER_INSTALL_SCRIPT;
  const step = script.indexOf('sh scripts/install-bgrep.sh /usr/local/bin');
  expect(step).toBeGreaterThan(script.indexOf('git checkout -q --force'));
  expect(script).toMatch(/timeout \d+ sudo sh scripts\/install-bgrep\.sh .*\|\|\n {2}echo/);
  expect(script).toMatch(/apt-get install -y -qq ripgrep' .*\|\|\n {4}echo/);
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

  test('comes after the runner bundle, whose build empties dist/', () => {
    const bundle = script.indexOf('--cwd packages/runtime build');
    expect(bundle).toBeGreaterThan(script.indexOf('bun run build:native'));
    expect(step).toBeGreaterThan(bundle);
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

describe('a base image that is only Ubuntu with root (Railway)', () => {
  const script = RUNNER_INSTALL_SCRIPT;

  test("installs the commit's Bun before anything uses it", () => {
    const pinned = require('../../../../package.json').packageManager.replace('bun@', '');
    const line = script.split('\n').find((l) => l.includes('BUN_VERSION="$(sed'))!;
    const read = Bun.spawnSync(['bash', '-c', `${line.trim()}; printf %s "$BUN_VERSION"`], {
      cwd: `${import.meta.dir}/../../../..`,
    });
    expect(read.stdout.toString()).toBe(pinned);
    expect(script.indexOf('BUN="$(command -v bun)"')).toBeLessThan(
      script.indexOf('bun install --frozen-lockfile'),
    );
  });

  test('tells Claude Code it is in a sandbox only when the runner is root', () => {
    expect(script).toContain('if [ "$(id -u "$RUN_USER")" = "0" ]; then SANDBOX_ENV_LINE=');
    const unit = script.slice(script.indexOf('<<UNIT'), script.indexOf('\nUNIT\n'));
    expect(unit).toContain('\n$SANDBOX_ENV_LINE\n');
  });
});

describe('starting the runner without systemd (Railway)', () => {
  const heredoc = (tag: string, quoted: boolean) => {
    const open = quoted ? `<<'${tag}'\n` : `<<${tag}\n`;
    const start = RUNNER_INSTALL_SCRIPT.indexOf(open) + open.length;
    return RUNNER_INSTALL_SCRIPT.slice(start, RUNNER_INSTALL_SCRIPT.indexOf(`\n${tag}\n`, start));
  };

  test('the loop reads the env file when it starts, never at install', () => {
    // What the installer writes, with its own variables filled in.
    const written = Bun.spawnSync(['bash', '-c', `cat <<LOOP\n${heredoc('LOOP', false)}\nLOOP`], {
      env: {
        PATH: process.env.PATH,
        INSTALL_DIR: '/opt/funny',
        ENV_FILE: '/etc/funny/sandbox.env',
        RUN_USER: 'root',
        RUN_HOME: '/root',
        BUN: '/usr/local/bin/bun',
        RUNNER_ENTRY: 'dist/index.js',
        CLAUDE_ENV_LINE: 'Environment=CLAUDE_BINARY_PATH=/opt/claude',
        SANDBOX_ENV_LINE: 'Environment=IS_SANDBOX=1',
      },
    }).stdout.toString();
    expect(written).toContain('echo $$ > ');
    expect(written).toContain('export "$line"; done < /etc/funny/sandbox.env');
    expect(written).toContain('CLAUDE_BINARY_PATH=/opt/claude IS_SANDBOX=1\n');
    expect(written).toContain('runuser -u root -- /usr/local/bin/bun dist/index.js');
    expect(written).toContain('|| cat "$CLAUDE_BINARY_PATH" >/dev/null 2>&1 &\n');
    expect(Bun.spawnSync(['sh', '-n'], { stdin: Buffer.from(written) }).exitCode).toBe(0);
  });

  test('the control script leaves the unit to systemd where it runs', () => {
    const control = heredoc('CONTROL', true);
    expect(Bun.spawnSync(['sh', '-n'], { stdin: Buffer.from(control) }).exitCode).toBe(0);
    expect(control).toContain(
      'if [ -d /run/systemd/system ]; then exec systemctl "$1" funny-runner.service; fi',
    );
    expect(control.indexOf('exec systemctl')).toBeLessThan(control.indexOf('alive()'));
  });

  test('a template from before the control script still starts through its unit', () => {
    const command = startRunnerCommand({ A: 'b' })._unsafeUnwrap();
    const last = command.split('\n').at(-1)!;
    // The control script does not exist here, as in an older template.
    const run = Bun.spawnSync(['sh', '-c', `sudo() { echo "$@"; }; ${last}`]);
    expect(run.stdout.toString().trim()).toBe('systemctl restart funny-runner.service');
  });
});
