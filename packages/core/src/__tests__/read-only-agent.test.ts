/**
 * A read-only agent (the issue factory's reviewer, triage and sentinel): only
 * reading tools, decided before any saved rule, and Bash held by the SDK's OS
 * sandbox. The sandbox itself is the SDK's; this checks what funny asks of it.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { READ_ONLY_AGENT_TOOLS } from '@funny/shared/models';

import { codexConfigOverrides } from '../agents/codex-config.js';
import {
  detectReadOnlySandboxMode,
  escapeSocketPaths,
  readOnlyDenial,
  readOnlySandboxSettings,
  resetReadOnlySandboxMode,
  withSettingsHooksOff,
  providerLoginPaths,
} from '../agents/read-only.js';
import { SDKClaudeProcess } from '../agents/sdk-claude.js';

describe('readOnlyDenial', () => {
  test('reading tools and Bash pass; writing, web, subagents and MCP tools do not', () => {
    for (const tool of ['Read', 'Glob', 'Grep', 'Bash']) {
      expect(readOnlyDenial(tool, { command: 'git log', file_path: '/w/a.ts' }, ['/w'])).toBeNull();
    }
    for (const tool of ['Edit', 'Write', 'NotebookEdit', 'WebFetch', 'mcp__funny__x']) {
      expect(readOnlyDenial(tool, {}, ['/w'])).toContain('may only read');
    }
  });

  // The reviewer runs its review axes in sub-agents, each with a fresh context.
  test("a built-in sub-agent in the foreground may start; its tools are checked like the thread's", () => {
    for (const tool of ['Agent', 'Task']) {
      expect(
        readOnlyDenial(tool, { prompt: 'review', subagent_type: 'general-purpose' }, ['/w']),
      ).toBeNull();
      expect(
        readOnlyDenial(tool, { prompt: 'review', subagent_type: 'Explore' }, ['/w']),
      ).toBeNull();
      expect(readOnlyDenial(tool, { prompt: 'review' }, ['/w'])).toBeNull();
    }
  });

  test("a user's or a checkout's agent, or one in the background, may not", () => {
    expect(
      readOnlyDenial('Agent', { prompt: 'x', subagent_type: 'repo-deployer' }, ['/w']),
    ).toContain('repo-deployer is not available');
    expect(
      readOnlyDenial('Agent', { prompt: 'x', subagent_type: 'Explore', run_in_background: true }, [
        '/w',
      ]),
    ).toContain('foreground');
  });

  test('a command that asks to leave the sandbox is denied', () => {
    expect(
      readOnlyDenial('Bash', { command: 'git push', dangerouslyDisableSandbox: true }, ['/w']),
    ).toContain('sandbox');
  });
});

describe('reading tools stay in the checkout (they run outside the sandbox)', () => {
  const base = mkdtempSync(join(tmpdir(), 'ro-roots-'));
  const checkout = join(base, 'checkout');
  const inputs = join(base, 'inputs');
  const secret = join(base, 'funny-data');
  mkdirSync(checkout);
  mkdirSync(inputs);
  mkdirSync(secret);
  writeFileSync(join(secret, 'encryption.keys.json'), '{}');
  writeFileSync(join(inputs, 'issue.md'), '# Issue');
  // A junction needs no privilege on Windows; elsewhere the type is ignored.
  symlinkSync(secret, join(checkout, 'innocent'), 'junction');
  const roots = [checkout, inputs];

  test('a file of the checkout or of the role inputs can be read', () => {
    expect(readOnlyDenial('Read', { file_path: join(checkout, 'src/a.ts') }, roots)).toBeNull();
    expect(readOnlyDenial('Read', { file_path: join(inputs, 'issue.md') }, roots)).toBeNull();
    expect(readOnlyDenial('Grep', { pattern: 'x' }, roots)).toBeNull();
  });

  test("funny's data, or any file outside, cannot", () => {
    expect(
      readOnlyDenial('Read', { file_path: join(secret, 'encryption.keys.json') }, roots),
    ).toContain('outside');
    expect(readOnlyDenial('Read', { file_path: '/etc/passwd' }, roots)).toContain('outside');
    expect(readOnlyDenial('Grep', { pattern: 'key', path: secret }, roots)).toContain('outside');
    expect(readOnlyDenial('Glob', { pattern: `${secret}/**` }, roots)).toContain('outside');
    expect(
      readOnlyDenial('Read', { file_path: join(checkout, '../funny-data/x') }, roots),
    ).toContain('outside');
  });

  test('nor by the forms of a path the tools expand', () => {
    for (const path of ['~', '~/.ssh', ' ~/.ssh ', ' /etc/passwd', '\t/etc']) {
      expect(readOnlyDenial('Read', { file_path: path }, roots)).toContain('outside');
      expect(readOnlyDenial('Grep', { pattern: 'x', path }, roots)).toContain('outside');
      expect(readOnlyDenial('Glob', { pattern: '*', path }, roots)).toContain('outside');
    }
  });

  test('nor by a pattern that leaves the folder it starts in', () => {
    for (const pattern of ['../funny-data/*', '{src,../funny-data}/*', '~/.ssh/*', 'innocent/*']) {
      expect(readOnlyDenial('Glob', { pattern }, roots)).toContain('outside');
      expect(readOnlyDenial('Grep', { pattern: 'x', glob: pattern }, roots)).toContain('outside');
    }
    for (const pattern of ['**/*.ts', 'src/{a,b}..c/*', '!**/dist/**', '~backup/*']) {
      expect(readOnlyDenial('Glob', { pattern }, roots)).toBeNull();
    }
  });

  test('nor through a symlink inside the checkout', () => {
    expect(
      readOnlyDenial('Read', { file_path: join(checkout, 'innocent/encryption.keys.json') }, roots),
    ).toContain('outside');
  });
});

describe('what a profile or a linked worktree adds', () => {
  test('the login of a configuration folder other than the default is hidden', () => {
    const logins = providerLoginPaths({
      CLAUDE_CONFIG_DIR: '/h/.claude-work',
      CODEX_HOME: '/h/cx',
    });
    expect(logins).toEqual(['/h/.claude-work/.credentials.json', '/h/cx/auth.json']);
    expect(providerLoginPaths({})).toEqual([]);
    const overrides = codexConfigOverrides(
      { readOnly: true, env: { CODEX_HOME: '/h/cx' } },
      {},
    ).join('\n');
    expect(overrides).toContain('"/h/cx/auth.json" = "none"');
  });

  test("the main repository's git folder cannot be written from a linked worktree", () => {
    const git = ['/repo/.git/worktrees/w', '/repo/.git'];
    for (const mode of ['strict', 'socket-denylist'] as const) {
      const settings = readOnlySandboxSettings('/w', '/h', mode, 1000, [], git);
      expect(settings.filesystem?.denyWrite).toEqual(['/w', ...git]);
    }
  });
});

describe('readOnlySandboxSettings', () => {
  const settings = readOnlySandboxSettings('/work/tree', '/home/u');

  test('Bash runs sandboxed or not at all', () => {
    expect(settings).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
    });
  });

  test('no writes to the checkout and no network', () => {
    expect(settings.filesystem?.denyWrite).toEqual(['/work/tree']);
    expect(settings.network).toMatchObject({ allowedDomains: [], strictAllowlist: true });
  });

  test('no GitHub or provider credentials', () => {
    const vars = settings.credentials?.envVars?.map((v) => `${v.name}:${v.mode}`) ?? [];
    expect(vars).toContain('GH_TOKEN:deny');
    expect(vars).toContain('GITHUB_TOKEN:deny');
    expect(vars).toContain('ANTHROPIC_API_KEY:deny');
    const files = settings.credentials?.files?.map((f) => f.path) ?? [];
    expect(files).toContain(join('/home/u', '.config/gh'));
    expect(files).toContain(join('/home/u', '.git-credentials'));
    expect(files).toContain(join('/home/u', '.funny'));
    expect(files).toContain(join('/home/u', '.claude/.credentials.json'));
    const withData = readOnlySandboxSettings('/w', '/home/u', 'strict', 0, ['/srv/funny-data']);
    expect(withData.credentials?.files?.map((f) => f.path)).toContain('/srv/funny-data');
  });
});

describe('the socket-denylist mode, for hosts that refuse nested user namespaces', () => {
  const settings = readOnlySandboxSettings('/work/tree', '/home/u', 'socket-denylist', 1000);

  test('allows Unix sockets but hides the ones that run code outside the sandbox', () => {
    expect(settings.network).toMatchObject({
      allowedDomains: [],
      strictAllowlist: true,
      allowAllUnixSockets: true,
    });
    expect(settings.filesystem?.denyRead).toEqual(escapeSocketPaths(1000));
    expect(escapeSocketPaths(1000)).toContain('/run/user/1000');
    expect(escapeSocketPaths(1000)).toContain('/var/run/docker.sock');
    expect(escapeSocketPaths(1000)).toContain('/tmp/tmux-1000');
  });

  test('keeps every other guard of the strict mode', () => {
    expect(settings).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: { denyWrite: ['/work/tree'] },
    });
  });

  test('the strict mode does not allow Unix sockets', () => {
    expect(readOnlySandboxSettings('/w', '/h').network).not.toHaveProperty('allowAllUnixSockets');
  });
});

describe('detectReadOnlySandboxMode', () => {
  beforeEach(() => resetReadOnlySandboxMode());

  test('strict where a nested user namespace works, socket-denylist where it does not', async () => {
    expect(await detectReadOnlySandboxMode(async () => true, 'linux')).toBe('strict');
    resetReadOnlySandboxMode();
    expect(await detectReadOnlySandboxMode(async () => false, 'linux')).toBe('socket-denylist');
  });

  test('probes once per process', async () => {
    let probes = 0;
    const probe = async () => {
      probes += 1;
      return false;
    };
    await detectReadOnlySandboxMode(probe, 'linux');
    await detectReadOnlySandboxMode(probe, 'linux');
    expect(probes).toBe(1);
  });

  test('off Linux it is strict, without probing', async () => {
    let probed = false;
    const mode = await detectReadOnlySandboxMode(async () => {
      probed = true;
      return false;
    }, 'darwin');
    expect(mode).toBe('strict');
    expect(probed).toBe(false);
  });
});

describe('the pre-tool hook of a read-only Claude agent', () => {
  const hook = (proc: SDKClaudeProcess, tool: string, toolInput: unknown) =>
    (proc as any).preToolUseHook({ tool_name: tool, tool_input: toolInput }, undefined, {
      signal: new AbortController().signal,
    });
  let lookups = 0;
  let bypasses = 0;
  const proc = new SDKClaudeProcess({
    prompt: 'review',
    cwd: '/work/tree',
    readOnly: true,
    allowedTools: [...READ_ONLY_AGENT_TOOLS],
    // A saved "always allow" that would let anything through.
    permissionRuleLookup: async () => {
      lookups += 1;
      return { decision: 'allow' };
    },
    bypassExecutor: async () => {
      bypasses += 1;
      return { output: 'ran on the host' };
    },
  });

  test('a writing tool is denied even when a saved rule allows it', async () => {
    const decision = await hook(proc, 'Edit', { file_path: '/work/tree/a.ts' });
    expect(decision.hookSpecificOutput.permissionDecision).toBe('deny');
  });

  test('Bash is allowed into the sandbox, without saved rules or the host executor', async () => {
    const decision = await hook(proc, 'Bash', { command: 'cat ~/.claude/settings.json' });
    expect(decision.hookSpecificOutput.permissionDecision).toBe('allow');
    expect(lookups).toBe(0);
    expect(bypasses).toBe(0);
  });

  // The SDK sends a sub-agent's tool calls through the same hook, marked with its agent_id.
  test("a sub-agent's writing tool is denied like the thread's own", async () => {
    const decision = await (proc as any).preToolUseHook(
      { tool_name: 'Write', tool_input: { file_path: '/work/tree/a.ts' }, agent_id: 'sub-1' },
      undefined,
      { signal: new AbortController().signal },
    );
    expect(decision.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(lookups).toBe(0);
  });
});

describe('withSettingsHooksOff', () => {
  test("turns the settings files' hooks off and keeps the other flag settings", () => {
    expect(withSettingsHooksOff({ fastMode: true })).toEqual({
      fastMode: true,
      disableAllHooks: true,
    });
    expect(withSettingsHooksOff(undefined)).toEqual({ disableAllHooks: true });
    // A settings file path is not an object of flag settings: replaced.
    expect(withSettingsHooksOff('/tmp/settings.json')).toEqual({ disableAllHooks: true });
  });
});
