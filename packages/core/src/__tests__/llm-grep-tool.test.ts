import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import type { AgentContext, AgentRole } from '../agents/llm/agent-context.js';
import { AgentExecutor } from '../agents/llm/agent-executor.js';
import { requestBodyText } from './helpers/test-helpers.js';

const role: AgentRole = {
  name: 'review',
  systemPrompt: 'Review changes',
  model: 'external-model',
  provider: 'openai',
  tools: [],
  maxTurns: 3,
};

let root: string;
let bin: string;
let cwd: string;
let fetchSpy: MockInstance<typeof fetch> | undefined;
const inheritedPath = process.env.PATH;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'funny-grep-tool-'));
  bin = join(root, 'bin');
  cwd = join(root, 'checkout');
  mkdirSync(bin);
  mkdirSync(cwd);
});

afterEach(() => {
  process.env.PATH = inheritedPath;
  fetchSpy?.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

function fakeCommand(name: string, script: string): void {
  const file = join(bin, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
}

/** What the model receives after it calls the `grep` tool with `args`. */
async function grepTool(args: Record<string, string>): Promise<string> {
  const toolCall = {
    id: 'call-1',
    type: 'function',
    function: { name: 'grep', arguments: JSON.stringify(args) },
  };
  const done = '{"status":"passed","findings":[],"fixes_applied":0}';
  fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: null, tool_calls: [toolCall] } }] }),
    )
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: done } }] }));
  const context: AgentContext = {
    branch: 'feature',
    baseBranch: 'main',
    worktreePath: cwd,
    tier: 'small',
    previousResults: [],
    diffStats: { files_changed: 0, lines_added: 0, lines_deleted: 0, changed_files: [] },
  };
  await new AgentExecutor('http://127.0.0.1:8317/v1', 'model').execute(role, context);
  return JSON.parse(requestBodyText(fetchSpy.mock.calls[1][1]?.body)).messages[3].content;
}

describe.skipIf(process.platform === 'win32')('grep tool of the LLM API agent', () => {
  it('does not run grep when ripgrep finds nothing', async () => {
    fakeCommand('rg', 'exit 1');
    fakeCommand('grep', `touch '${join(root, 'grep-ran')}'; echo 'node_modules/a.js:1:needle'`);
    process.env.PATH = `${bin}${delimiter}${inheritedPath}`;

    expect(await grepTool({ pattern: 'needle' })).toBe('No matches.');
    expect(existsSync(join(root, 'grep-ran'))).toBe(false);
  });

  it('tells the agent why ripgrep failed, with the matches it did find', async () => {
    fakeCommand('rg', `echo 'a.ts:1:needle'; echo 'b.ts: Permission denied' >&2; exit 2`);
    process.env.PATH = `${bin}${delimiter}${inheritedPath}`;

    const output = await grepTool({ pattern: 'needle' });
    expect(output).toContain('a.ts:1:needle');
    expect(output).toContain('Error: b.ts: Permission denied');
  });

  it('uses grep when ripgrep is not installed', async () => {
    fakeCommand('grep', `printf '<%s>' "$@"`);
    process.env.PATH = bin;

    const output = await grepTool({ pattern: 'a|b', path: 'src', file_glob: '*.ts' });
    expect(output).toContain('<--include=*.ts>');
    expect(output).toEndWith('<-e><a|b><--><src>');
  });

  it('passes quotes and leading dashes as plain values, never to a shell', async () => {
    fakeCommand('rg', `printf '<%s>' "$@"`);
    process.env.PATH = `${bin}${delimiter}${inheritedPath}`;
    const injected = `x'; touch '${join(root, 'injected')}'; echo '`;

    const output = await grepTool({ pattern: `-it's`, path: injected, file_glob: injected });
    expect(output).toContain(`<--regexp=-it's><--><${injected}>`);
    expect(output).toContain(`<--glob=${injected}>`);
    expect(existsSync(join(root, 'injected'))).toBe(false);
  });
});
