/** The commands of each operating system (openspec sandbox-desktop-variants, D6). */
import { describe, expect, test } from 'bun:test';

import { SANDBOX_VARIANTS } from '@funny/shared/sandbox-variant';

import { DESKTOP_INSTALL_SCRIPT } from '../desktop-install-script.js';
import { createFakeSandboxProvider } from '../providers/fake/fake-provider.js';
import { runnerCommandsFor } from '../runner-commands.js';
import {
  linuxStartCommand,
  RUNNER_INSTALL_SCRIPT,
  runnerInstallCommand,
} from '../runner-install-script.js';
import { expectOk } from '../testing/provider-contract.js';

const provider = createFakeSandboxProvider('fake-valid');
const handle = { providerId: 'fake', sandboxId: 's1' };
const validBash = (script: string) =>
  Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(script) }).exitCode === 0;

describe('the Linux commands', () => {
  test.each(SANDBOX_VARIANTS.filter((v) => v !== 'windows'))('%s keeps them', async (variant) => {
    const commands = runnerCommandsFor(variant);
    expect(commands.installScript).toBe(RUNNER_INSTALL_SCRIPT);
    expect(commands.variantScript).toBe(variant === 'desktop' ? DESKTOP_INSTALL_SCRIPT : undefined);
    expect(expectOk(await commands.start(provider, handle, 'A=1'))).toBe(
      expectOk(await linuxStartCommand(provider, handle, 'A=1')),
    );
    expect(commands.projectParent('/home/me')).toBe(
      `sudo mkdir -p '/home/me' && sudo chown "$(id -un)" '/home/me'`,
    );
  });
});

describe('the Windows commands', () => {
  const commands = runnerCommandsFor('windows');
  const build = { commit: 'a'.repeat(40), version: 'v1', repoUrl: 'https://github.com/o/r.git' };

  test('are valid bash and use nothing Linux only', async () => {
    const scripts = [
      commands.variantScript ?? '',
      runnerInstallCommand(build, commands.installScript),
      expectOk(await commands.start(provider, handle, 'A=1')),
      commands.projectParent('/home/me'),
    ];
    for (const script of scripts) {
      expect(validBash(script)).toBe(true);
      expect(script).toContain('unset MSYS2_ARG_CONV_EXCL');
      expect(script).not.toMatch(/\b(sudo|apt-get|systemctl)\b/);
    }
  });

  test('the runner starts on the signed-in desktop, where windows can be seen', () => {
    expect(commands.installScript).toContain('-LogonType Interactive -RunLevel Highest');
    expect(commands.installScript).toContain('New-ScheduledTaskTrigger -AtLogOn');
  });

  // Bun never runs the package's install script, so its bin/claude.exe stays a text notice.
  test("Claude Code is the platform package's executable, once it has answered", () => {
    expect(commands.installScript).toContain(
      'CLAUDE_EXE="$CLAUDE_PREFIX/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe"',
    );
    expect(commands.installScript).toContain('"$CLAUDE_EXE" --version');
    expect(commands.installScript).not.toContain('claude-code/bin/claude.exe');
  });

  test('a template holds no runner that starts by itself without its env file', () => {
    expect(commands.installScript).toContain('if (-not (Test-Path $envFile)) { exit 0 }');
  });

  test('Defender skips the install only while it runs', () => {
    const script = commands.installScript;
    expect(script.indexOf("trap 'defender Remove' EXIT")).toBeLessThan(
      script.indexOf('\ndefender Add\n'),
    );
  });

  /** Runs the command with `C:` and `/etc/fstab` in a temporary folder. */
  const parent = (path: string) => {
    const command = commands
      .projectParent(path)
      .replaceAll("mkdir -p 'C:", "mkdir -p './C:")
      .replaceAll('/etc/fstab', './fstab');
    return Bun.spawnSync(
      ['bash', '-c', `cd "$(mktemp -d)" && touch fstab && { ${command}\n${command}\n}; cat fstab`],
      { stderr: 'pipe' },
    );
  };

  test('Git Bash sees the folder of the drive the runner uses, mounted once', () => {
    expect(parent('/Users/me/code').stdout.toString()).toBe(
      'C:/Users /Users none binary,posix=0,noacl,user 0 0\n',
    );
  });

  test("a project under one of Git Bash's own folders is refused, with the reason", () => {
    for (const path of ['/usr/src', '/tmp/x', '/c/code']) {
      const run = parent(path);
      expect(run.exitCode).toBe(1);
      expect(run.stderr.toString()).toContain('cannot hold a project under');
    }
  });
});
