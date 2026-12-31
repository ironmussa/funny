import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CHECK_TOOL, checkRedirectReason } from '../agents/check-redirect.js';
import { SDKClaudeProcess } from '../agents/sdk-claude.js';

describe('checkRedirectReason', () => {
  test('a plain vitest call points at the tool with its scope and filter', () => {
    const reason = checkRedirectReason('npx vitest run src/a.test.ts -t "parses dates"')!;
    expect(reason).toContain(CHECK_TOOL);
    expect(reason).toContain('{"kind":"test","scope":["src/a.test.ts"],"filter":"parses dates"}');
    expect(reason).toContain('"command":"npx vitest run src/a.test.ts -t \\"parses dates\\""');
  });

  test('after a cd, the exact command is the call (the package may use another tool)', () => {
    const reason = checkRedirectReason('cd packages/client && npx vitest run src/a.test.ts')!;
    expect(reason).toContain(
      '{"kind":"test","command":"cd packages/client && npx vitest run src/a.test.ts"}',
    );
    expect(reason).not.toContain('"scope"');
  });

  test('a check that only trims its output is redirected without the readers', () => {
    const reason = checkRedirectReason(
      'cd packages/server && bun test src/a.test.ts 2>&1 | tail -20',
    )!;
    expect(reason).toContain('"command":"cd packages/server && bun test src/a.test.ts 2>&1"');
    expect(reason).toContain('No need to trim');
    expect(checkRedirectReason('npx vitest run src/a.test.ts | tail')).toContain(
      '{"kind":"test","scope":["src/a.test.ts"]}',
    );
  });

  test('a plain node --test is redirected; one that writes to a file is not', () => {
    const reason = checkRedirectReason('node --test tests/*.test.mjs 2>&1 | tail -30')!;
    expect(reason).toContain('{"kind":"test","scope":["tests/*.test.mjs"]}');
    expect(reason).toContain('"command":"node --test tests/*.test.mjs 2>&1"');
    expect(
      checkRedirectReason('node --test --test-reporter=tap tests/*.test.mjs > out.tap'),
    ).toBeNull();
  });

  test.each([
    'bun test $(find src -name "*.test.ts") 2>&1 | grep pass',
    'npx vitest run | tee out.log',
    'bun run lint && bun run typecheck',
    'npx vitest run > /tmp/out.log',
    'git status',
    'cat package.json',
  ])('%s runs unchanged', (command) => {
    expect(checkRedirectReason(command)).toBeNull();
  });
});

describe('checkRedirectReason for commands the project declares', () => {
  const context = {
    declared: { test: { command: 'sh t.sh' }, build: { command: 'cd out && make' } },
    isHere: (dir: string) => dir === '/repo',
  };
  const reason = (command: string) => checkRedirectReason(command, context);

  test.each([
    ['sh t.sh', '{"kind":"test"}'],
    ['cd /repo && sh t.sh 2>&1 | tail -20', '{"kind":"test"}'],
    ['JOBS=2 REPOS="a b" sh t.sh', '{"kind":"test","command":"JOBS=2 REPOS=\\"a b\\" sh t.sh"}'],
    ['cd /repo && JOBS=2 sh t.sh', '{"kind":"test","command":"JOBS=2 sh t.sh"}'],
    ['cd out && make', '{"kind":"build"}'],
  ])('%s is redirected', (command, call) => {
    expect(reason(command)).toContain(`call it with ${call}.`);
  });

  test.each([
    'sh t.sh --wide',
    'sh t.sh && git push',
    'sh t.sh > out.log',
    'cd other && sh t.sh',
    'make',
    'cat t.sh',
  ])('%s runs unchanged', (command) => {
    expect(reason(command)).toBeNull();
  });

  test('another check of a declared kind is called with its own command', () => {
    // Without it the tool would run the declared command, not this one.
    const text = reason('npx vitest run src/a.test.ts')!;
    expect(text).toContain('{"kind":"test","command":"npx vitest run src/a.test.ts"}');
    expect(text).not.toContain('"scope"');
    expect(reason('npx eslint src')).toContain('{"kind":"lint","scope":["src"]}');
  });
});

describe('SDKClaudeProcess PreToolUse redirect of a declared check', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const decide = async (redirectChecks: boolean) => {
    dir = mkdtempSync(join(tmpdir(), 'funny-redirect-'));
    writeFileSync(join(dir, '.funny.json'), JSON.stringify({ checks: { test: 'sh t.sh' } }));
    const result = await new SDKClaudeProcess({ prompt: 'hi', cwd: dir, redirectChecks })[
      'preToolUseHook'
    ]({ tool_name: 'Bash', tool_input: { command: `cd ${dir} && sh t.sh` } }, 'toolu_1', {
      signal: new AbortController().signal,
    });
    return result?.hookSpecificOutput?.permissionDecisionReason ?? '';
  };

  test('reads the declaration of the thread directory, under the project setting', async () => {
    expect(await decide(true)).toContain('{"kind":"test"}');
    rmSync(dir, { recursive: true, force: true });
    expect(await decide(false)).not.toContain(CHECK_TOOL);
  });
});

describe('SDKClaudeProcess PreToolUse redirect', () => {
  const hook = (redirectChecks: boolean, toolName: string, command: string) =>
    new SDKClaudeProcess({ prompt: 'hi', cwd: '/tmp', redirectChecks })['preToolUseHook'](
      { tool_name: toolName, tool_input: { command } },
      'toolu_1',
      { signal: new AbortController().signal },
    );

  test('denies a plain check with the redirect reason when the setting is on', async () => {
    const result = await hook(true, 'Bash', 'npx vitest run');
    expect(result.hookSpecificOutput).toMatchObject({
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringContaining(CHECK_TOOL),
    });
  });

  test('lets it through when the setting is off', async () => {
    const result = await hook(false, 'Bash', 'npx vitest run');
    expect(result?.hookSpecificOutput?.permissionDecisionReason ?? '').not.toContain(CHECK_TOOL);
  });

  test('never touches other tools or compound commands', async () => {
    for (const [tool, command] of [
      ['Bash', 'npx vitest run 2>&1 | tee out.log'],
      ['Read', 'npx vitest run'],
    ]) {
      const result = await hook(true, tool, command);
      expect(result?.hookSpecificOutput?.permissionDecisionReason ?? '').not.toContain(CHECK_TOOL);
    }
  });
});
