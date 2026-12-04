import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolveCodexExecutable } from '../agents/codex-binary.js';
import {
  answersFromText,
  approvalDecision,
  parseUserInputRequest,
  toCodexItem,
} from '../agents/codex-items.js';

const request = parseUserInputRequest({
  threadId: 't',
  turnId: 'u',
  itemId: 'q',
  questions: [
    {
      id: 'indent',
      header: 'Indentation',
      question: 'Tabs or spaces?',
      options: [
        { label: 'Tabs', description: 'Tab characters.' },
        { label: 'Spaces', description: 'Space characters.' },
      ],
    },
    { id: 'name', header: 'Name', question: 'Project name?', options: [] },
  ],
})!;

describe('answersFromText', () => {
  test('reads each question block of the card: an option by its label, other text as written', () => {
    const text =
      '[Indentation] Tabs or spaces?\n→ Tabs — Tab characters.\n\n[Name] Project name?\n→ Other — stardust';
    expect(answersFromText(request, text)).toEqual({
      indent: { answers: ['Tabs'] },
      name: { answers: ['stardust'] },
    });
  });

  test('a reply typed in the composer answers every question with the whole text', () => {
    expect(answersFromText(request, 'spaces please')).toEqual({
      indent: { answers: ['spaces please'] },
      name: { answers: ['spaces please'] },
    });
  });
});

test('an unreadable question request is refused', () => {
  expect(parseUserInputRequest({ threadId: 't', questions: [] })).toBeNull();
});

test('funny decisions map onto Codex approval decisions', () => {
  expect(approvalDecision('allow_once')).toBe('accept');
  expect(approvalDecision('allow_always')).toBe('acceptForSession');
  expect(approvalDecision('deny')).toBe('decline');
});

test('items funny shows no card for are skipped', () => {
  expect(toCodexItem({ type: 'userMessage', id: 'u', content: [] })).toBeNull();
  expect(toCodexItem({ type: 'agentMessage' })).toBeNull();
});

describe('resolveCodexExecutable', () => {
  test('an explicit native binary is used as is', () => {
    expect(resolveCodexExecutable({ CODEX_BINARY_PATH: '/opt/codex' }).path).toBe('/opt/codex');
  });

  test("npm's codex.js launcher is replaced with the native binary it would start", async () => {
    const root = await mkdtemp(join(tmpdir(), 'funny-codex-bin-'));
    try {
      const triple =
        process.platform === 'win32'
          ? 'x86_64-pc-windows-msvc'
          : process.platform === 'darwin'
            ? process.arch === 'arm64'
              ? 'aarch64-apple-darwin'
              : 'x86_64-apple-darwin'
            : process.arch === 'arm64'
              ? 'aarch64-unknown-linux-musl'
              : 'x86_64-unknown-linux-musl';
      const platformPackage = {
        'x86_64-pc-windows-msvc': '@openai/codex-win32-x64',
        'aarch64-apple-darwin': '@openai/codex-darwin-arm64',
        'x86_64-apple-darwin': '@openai/codex-darwin-x64',
        'aarch64-unknown-linux-musl': '@openai/codex-linux-arm64',
        'x86_64-unknown-linux-musl': '@openai/codex-linux-x64',
      }[triple];
      const codexDir = join(root, 'node_modules', '@openai', 'codex');
      await mkdir(join(codexDir, 'bin'), { recursive: true });
      await writeFile(join(codexDir, 'package.json'), '{"name":"@openai/codex"}');
      await writeFile(join(codexDir, 'bin', 'codex.js'), '');
      const nativeDir = join(root, 'node_modules', platformPackage, 'vendor', triple);
      await mkdir(join(nativeDir, 'bin'), { recursive: true });
      await writeFile(join(root, 'node_modules', platformPackage, 'package.json'), '{}');
      await writeFile(join(nativeDir, 'codex-package.json'), '{}');
      const binary = join(nativeDir, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
      await writeFile(binary, '');

      const resolved = resolveCodexExecutable({
        CODEX_BINARY_PATH: join(codexDir, 'bin', 'codex.js'),
      });
      expect(resolved.path).toBe(binary);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
