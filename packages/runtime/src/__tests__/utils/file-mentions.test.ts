import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { canCreateSymlinks } from '@funny/test-kit';

import {
  augmentPromptWithFiles,
  augmentPromptWithSymbols,
  hydrateReferencedFiles,
  stripInlineReferencedContent,
} from '../../utils/file-mentions.js';

describe('augmentPromptWithFiles', () => {
  let testDir: string;

  beforeEach(() => {
    testDir = join(
      tmpdir(),
      `file-mentions-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  // ── No-op cases ────────────────────────────────────────────

  test('returns prompt unchanged when fileReferences is undefined', async () => {
    const result = await augmentPromptWithFiles('hello world', undefined, testDir);
    expect(result).toBe('hello world');
  });

  test('returns prompt unchanged when fileReferences is empty array', async () => {
    const result = await augmentPromptWithFiles('hello world', [], testDir);
    expect(result).toBe('hello world');
  });

  // ── Single block ───────────────────────────────────────────

  test('merges uploaded files into the client inline block instead of adding a second block', async () => {
    writeFileSync(join(testDir, 'big.pdf'), '%PDF-1.4');
    const prompt =
      '<referenced-files>\n<file path="notes.md">\n# Notes\n</file>\n</referenced-files>\n\ngo';

    const result = await augmentPromptWithFiles(prompt, [{ path: 'big.pdf' }], testDir);

    expect(result.match(/<referenced-files>/g)).toHaveLength(1);
    expect(result).toContain('<file path="notes.md">\n# Notes\n</file>');
    expect(result).toContain('<file path="big.pdf"');
    expect(result.endsWith('\n\ngo')).toBe(true);
  });

  test('does not inline small binary files as text', async () => {
    writeFileSync(join(testDir, 'doc.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]));
    writeFileSync(join(testDir, 'blob'), Buffer.from([0x01, 0x00, 0x02]));

    const result = await augmentPromptWithFiles(
      'p',
      [{ path: 'doc.pdf' }, { path: 'blob' }],
      testDir,
    );

    expect(result).toContain(
      '<file path="doc.pdf" note="Binary file. Use the Read tool to access it." />',
    );
    expect(result).toContain(
      '<file path="blob" note="Binary file. Use the Read tool to access it." />',
    );
  });

  test('symbols go after the files block so it stays leading', async () => {
    writeFileSync(join(testDir, 'a.ts'), 'function foo() {}\n');
    const withFiles = await augmentPromptWithFiles('go', [{ path: 'a.ts' }], testDir);

    const result = await augmentPromptWithSymbols(
      withFiles,
      [{ path: 'a.ts', name: 'foo', kind: 'function', line: 1, endLine: 1 }],
      testDir,
    );

    expect(result.startsWith('<referenced-files>')).toBe(true);
    expect(result.indexOf('<referenced-symbols>')).toBeGreaterThan(
      result.indexOf('</referenced-files>'),
    );
    expect(result.endsWith('go')).toBe(true);
  });

  // ── Backlog manifest hydration ─────────────────────────────

  test('hydrateReferencedFiles inlines path-only entries and keeps the rest', async () => {
    writeFileSync(join(testDir, 'a.ts'), 'const a = 1;');
    const prompt =
      '<referenced-files>\n' +
      '<file path="notes.md">\n# kept inline\n</file>\n' +
      '<file path="big.pdf" note="Binary file. Use the Read tool to access it." />\n' +
      '<file path="a.ts" />\n' +
      '<file path="../escape.ts" />\n' +
      '</referenced-files>\n\ngo';

    const result = await hydrateReferencedFiles(prompt, testDir);

    expect(result.match(/<referenced-files>/g)).toHaveLength(1);
    expect(result).toContain('<file path="notes.md">\n# kept inline\n</file>');
    expect(result).toContain('<file path="big.pdf" note="Binary file.');
    expect(result).toContain('<file path="a.ts">\nconst a = 1;\n</file>');
    // Containment still applies: an escaping path is dropped, never read.
    expect(result).not.toContain('escape.ts');
    expect(result.endsWith('\n\ngo')).toBe(true);
  });

  test('hydrateReferencedFiles leaves prompts without path-only entries untouched', async () => {
    const prompt = '<referenced-files>\n<file path="x.md">\nx\n</file>\n</referenced-files>\n\ngo';
    expect(await hydrateReferencedFiles(prompt, testDir)).toBe(prompt);
    expect(await hydrateReferencedFiles('plain', testDir)).toBe('plain');
  });

  // ── Successful file inlining ───────────────────────────────

  test('inlines file content wrapped in <file> tags', async () => {
    writeFileSync(join(testDir, 'test.txt'), 'file content here');

    const result = await augmentPromptWithFiles('my prompt', [{ path: 'test.txt' }], testDir);

    expect(result).toContain('<referenced-files>');
    expect(result).toContain('</referenced-files>');
    expect(result).toContain('<file path="test.txt">');
    expect(result).toContain('file content here');
    expect(result).toContain('</file>');
  });

  test('adds <referenced-files> wrapper around all files', async () => {
    writeFileSync(join(testDir, 'a.txt'), 'content a');
    writeFileSync(join(testDir, 'b.txt'), 'content b');

    const result = await augmentPromptWithFiles(
      'prompt',
      [{ path: 'a.txt' }, { path: 'b.txt' }],
      testDir,
    );

    expect(result).toContain('<referenced-files>');
    expect(result).toContain('<file path="a.txt">');
    expect(result).toContain('content a');
    expect(result).toContain('<file path="b.txt">');
    expect(result).toContain('content b');
    expect(result).toContain('</referenced-files>');
  });

  test('prepends file context before the prompt', async () => {
    writeFileSync(join(testDir, 'test.txt'), 'data');

    const result = await augmentPromptWithFiles('my prompt', [{ path: 'test.txt' }], testDir);

    // File context should come before the prompt
    const fileContextEnd = result.indexOf('</referenced-files>');
    const promptStart = result.indexOf('my prompt');
    expect(fileContextEnd).toBeLessThan(promptStart);
  });

  test('handles files in subdirectories', async () => {
    mkdirSync(join(testDir, 'src', 'utils'), { recursive: true });
    writeFileSync(join(testDir, 'src', 'utils', 'helper.ts'), 'export const x = 1;');

    const result = await augmentPromptWithFiles(
      'prompt',
      [{ path: 'src/utils/helper.ts' }],
      testDir,
    );

    expect(result).toContain('<file path="src/utils/helper.ts">');
    expect(result).toContain('export const x = 1;');
  });

  // ── Path traversal blocking ────────────────────────────────

  test('blocks path traversal with ../', async () => {
    // Create a file outside the base path
    const outsideDir = join(tmpdir(), `outside-${Date.now()}`);
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'secret.txt'), 'sensitive data');

    try {
      const result = await augmentPromptWithFiles('prompt', [{ path: '../secret.txt' }], testDir);

      // The file should be silently skipped; prompt returned unchanged
      expect(result).toBe('prompt');
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  test('blocks deeply nested path traversal', async () => {
    const result = await augmentPromptWithFiles(
      'prompt',
      [{ path: 'src/../../etc/passwd' }],
      testDir,
    );

    // Should be silently skipped
    expect(result).toBe('prompt');
  });

  // M9: `resolved.startsWith(resolvedBase)` accepted sibling dirs with a shared prefix.
  test('blocks a sibling directory that shares the base name as a prefix', async () => {
    const sibling = `${testDir}-secrets`;
    mkdirSync(sibling, { recursive: true });
    writeFileSync(join(sibling, 'key.txt'), 'sensitive data');
    try {
      const name = sibling.split(/[\\/]/).pop()!;
      const result = await augmentPromptWithFiles(
        'prompt',
        [{ path: `../${name}/key.txt` }],
        testDir,
      );
      expect(result).toBe('prompt');
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  // Windows refuses symlinks without Developer Mode.
  test.skipIf(!canCreateSymlinks())(
    'blocks symlinks (file and folder) pointing outside the base',
    async () => {
      const outsideDir = `${testDir}-outside`;
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(join(outsideDir, 'secret.txt'), 'sensitive data');
      symlinkSync(join(outsideDir, 'secret.txt'), join(testDir, 'link.txt'));
      symlinkSync(outsideDir, join(testDir, 'linkdir'));
      mkdirSync(join(testDir, 'folder'));
      symlinkSync(join(outsideDir, 'secret.txt'), join(testDir, 'folder', 'inner-link.txt'));
      try {
        const result = await augmentPromptWithFiles(
          'prompt',
          [{ path: 'link.txt' }, { path: 'linkdir/secret.txt' }, { path: 'folder' }],
          testDir,
        );
        expect(result).not.toContain('sensitive data');
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }
    },
  );

  // ── File too large ─────────────────────────────────────────

  test('shows "too large" note for files > 100KB', async () => {
    // Create a file just over 100KB
    const bigContent = 'x'.repeat(101 * 1024);
    writeFileSync(join(testDir, 'big.txt'), bigContent);

    const result = await augmentPromptWithFiles('prompt', [{ path: 'big.txt' }], testDir);

    expect(result).toContain('<file path="big.txt"');
    expect(result).toContain('File too large to inline');
    expect(result).toContain('Use the Read tool');
    // Should NOT contain the actual file content
    expect(result).not.toContain('x'.repeat(100));
  });

  test('shows size in KB for large files', async () => {
    const size = 150 * 1024;
    writeFileSync(join(testDir, 'large.bin'), 'y'.repeat(size));

    const result = await augmentPromptWithFiles('prompt', [{ path: 'large.bin' }], testDir);

    expect(result).toContain('150KB');
  });

  // ── File not found ─────────────────────────────────────────

  test('shows "not found" note for missing files', async () => {
    const result = await augmentPromptWithFiles('prompt', [{ path: 'nonexistent.ts' }], testDir);

    expect(result).toContain('<file path="nonexistent.ts"');
    expect(result).toContain('File not found or unreadable');
  });

  // ── Total size limit (500KB) ───────────────────────────────

  test('respects 500KB total limit by marking subsequent files as too large', async () => {
    // Create several files that together exceed 500KB
    // File 1: 90KB (under per-file limit, total: 90KB)
    writeFileSync(join(testDir, 'file1.txt'), 'a'.repeat(90 * 1024));
    // File 2: 90KB (under per-file limit, total: 180KB)
    writeFileSync(join(testDir, 'file2.txt'), 'b'.repeat(90 * 1024));
    // File 3: 90KB (under per-file limit, total: 270KB)
    writeFileSync(join(testDir, 'file3.txt'), 'c'.repeat(90 * 1024));
    // File 4: 90KB (under per-file limit, total: 360KB)
    writeFileSync(join(testDir, 'file4.txt'), 'd'.repeat(90 * 1024));
    // File 5: 90KB (under per-file limit, total: 450KB)
    writeFileSync(join(testDir, 'file5.txt'), 'e'.repeat(90 * 1024));
    // File 6: 90KB (would exceed 500KB total)
    writeFileSync(join(testDir, 'file6.txt'), 'f'.repeat(90 * 1024));

    const result = await augmentPromptWithFiles(
      'prompt',
      [
        { path: 'file1.txt' },
        { path: 'file2.txt' },
        { path: 'file3.txt' },
        { path: 'file4.txt' },
        { path: 'file5.txt' },
        { path: 'file6.txt' },
      ],
      testDir,
    );

    // First five files should have their content inlined
    expect(result).toContain('a'.repeat(100));
    expect(result).toContain('b'.repeat(100));
    expect(result).toContain('c'.repeat(100));
    expect(result).toContain('d'.repeat(100));
    expect(result).toContain('e'.repeat(100));

    // The sixth file should be marked as too large because totalSize would exceed 500KB
    // It appears as a note rather than inlined content
    expect(result).toContain('file6.txt');
    expect(result).toContain('File too large to inline');
  });

  // ── Mixed scenarios ────────────────────────────────────────

  test('handles mix of existing, missing, and large files', async () => {
    writeFileSync(join(testDir, 'good.txt'), 'valid content');
    writeFileSync(join(testDir, 'huge.txt'), 'x'.repeat(101 * 1024));

    const result = await augmentPromptWithFiles(
      'prompt',
      [{ path: 'good.txt' }, { path: 'missing.txt' }, { path: 'huge.txt' }],
      testDir,
    );

    expect(result).toContain('<referenced-files>');
    // Inlined file
    expect(result).toContain('<file path="good.txt">');
    expect(result).toContain('valid content');
    // Missing file
    expect(result).toContain('<file path="missing.txt"');
    expect(result).toContain('File not found or unreadable');
    // Too large file
    expect(result).toContain('<file path="huge.txt"');
    expect(result).toContain('File too large to inline');
    // Prompt is still there
    expect(result).toContain('prompt');
  });

  test('preserves exact file content including newlines', async () => {
    const content = 'line1\nline2\nline3\n';
    writeFileSync(join(testDir, 'multi.txt'), content);

    const result = await augmentPromptWithFiles('prompt', [{ path: 'multi.txt' }], testDir);

    expect(result).toContain(content);
  });

  test('empty file is inlined (0 bytes)', async () => {
    writeFileSync(join(testDir, 'empty.txt'), '');

    const result = await augmentPromptWithFiles('prompt', [{ path: 'empty.txt' }], testDir);

    expect(result).toContain('<file path="empty.txt">');
    expect(result).toContain('</file>');
  });
});

describe('stripInlineReferencedContent', () => {
  test('collapses <file>…content…</file> to a self-closing tag', () => {
    const augmented =
      '<referenced-files>\n<file path="src/a.ts">\nconst x = 1;\n</file>\n</referenced-files>\n\nhi';
    const out = stripInlineReferencedContent(augmented);
    expect(out).toBe('<referenced-files>\n<file path="src/a.ts" />\n</referenced-files>\n\nhi');
  });

  test('preserves self-closing <file path="X" /> as-is', () => {
    const input = '<referenced-files>\n<file path="src/a.ts" />\n</referenced-files>\n\nhi';
    expect(stripInlineReferencedContent(input)).toBe(input);
  });

  test('preserves attributes other than path (e.g. note=…)', () => {
    const input =
      '<referenced-files>\n<file path="x" note="too big">\nfoo\n</file>\n</referenced-files>';
    const out = stripInlineReferencedContent(input);
    expect(out).toBe('<referenced-files>\n<file path="x" note="too big" />\n</referenced-files>');
  });

  test('handles file content that itself contains </referenced-files> literal', () => {
    // Real regression: thread-store.ts has the string `</referenced-files>` in
    // its source. When that file got inlined and persisted, the client-side
    // parser (non-greedy regex) terminated the block early and dumped the rest
    // of the source code into the message body.
    const evil =
      '<referenced-files>\n<file path="thread-store.ts">\n' +
      'messageContent = `<referenced-files>\\n${tags}\\n</referenced-files>\\n${content}`;\n' +
      '</file>\n</referenced-files>\n\nhello';
    const out = stripInlineReferencedContent(evil);
    expect(out).toBe(
      '<referenced-files>\n<file path="thread-store.ts" />\n</referenced-files>\n\nhello',
    );
    // No source code should leak through.
    expect(out).not.toContain('messageContent');
    expect(out).not.toContain('${content}');
  });

  test('collapses <folder>…</folder> (used by augmentPromptWithFiles for directories)', () => {
    const input =
      '<referenced-files>\n<folder path="src">\n<file path="src/a.ts">\nfoo\n</file>\n</folder>\n</referenced-files>';
    const out = stripInlineReferencedContent(input);
    expect(out).toBe('<referenced-files>\n<folder path="src"></folder>\n</referenced-files>');
  });

  test('collapses <symbol>…</symbol> to a self-closing tag', () => {
    const input =
      '<referenced-symbols>\n<symbol path="x.ts" name="foo" kind="function" line="1">\nfunction foo() {}\n</symbol>\n</referenced-symbols>';
    const out = stripInlineReferencedContent(input);
    expect(out).toBe(
      '<referenced-symbols>\n<symbol path="x.ts" name="foo" kind="function" line="1" />\n</referenced-symbols>',
    );
  });

  test('handles multiple sibling <file> blocks independently', () => {
    const input =
      '<referenced-files>\n' +
      '<file path="a.ts">\naaa\n</file>\n' +
      '<file path="b.ts">\nbbb\n</file>\n' +
      '</referenced-files>';
    const out = stripInlineReferencedContent(input);
    expect(out).toBe(
      '<referenced-files>\n<file path="a.ts" />\n<file path="b.ts" />\n</referenced-files>',
    );
  });

  test('returns content unchanged when there are no XML blocks', () => {
    const plain = 'hello world\nno tags here';
    expect(stripInlineReferencedContent(plain)).toBe(plain);
  });
});

describe('stripInlineReferencedContent', () => {
  test('replaces <file path="X">...content...</file> with self-closing tag', () => {
    const input =
      '<referenced-files>\n<file path="a.ts">\nconst x = 1;\n</file>\n</referenced-files>\nhello';
    const out = stripInlineReferencedContent(input);
    expect(out).toBe('<referenced-files>\n<file path="a.ts" />\n</referenced-files>\n\nhello');
  });

  test('preserves already-self-closing <file path="X" />', () => {
    const input = '<referenced-files>\n<file path="a.ts" />\n</referenced-files>';
    expect(stripInlineReferencedContent(input)).toBe(input);
  });

  test('handles inline content that itself contains </referenced-files>', () => {
    // Regression: file contents that contain literal `</referenced-files>` text
    // used to break the client-side parser, leaking source code into the message
    // body. After stripping, those inner literals are gone — only the path remains.
    const malicious =
      '<referenced-files>\n<file path="thread-store.ts">\n' +
      'const block = `<referenced-files>\\n${tags}\\n</referenced-files>`;\n' +
      'rest of file\n' +
      '</file>\n</referenced-files>\nprompt';
    const out = stripInlineReferencedContent(malicious);
    expect(out).toBe(
      '<referenced-files>\n<file path="thread-store.ts" />\n</referenced-files>\n\nprompt',
    );
    expect(out).not.toContain('const block');
  });

  test('strips folder contents while keeping the path-only wrapper', () => {
    const input =
      '<referenced-files>\n<folder path="src">\n<file path="src/a.ts">aaa</file>\n<file path="src/b.ts">bbb</file>\n</folder>\n</referenced-files>';
    expect(stripInlineReferencedContent(input)).toBe(
      '<referenced-files>\n<folder path="src"></folder>\n</referenced-files>',
    );
  });

  test('leaves file tags in the user text (outside the leading block) untouched', () => {
    const input = 'explain this XML: <file path="x.ts">keep me</file>';
    expect(stripInlineReferencedContent(input)).toBe(input);
  });

  test('strips symbol contents to self-closing form', () => {
    const input = '<symbol path="a.ts" name="foo" kind="function" line="1">\nfn body\n</symbol>';
    expect(stripInlineReferencedContent(input)).toBe(
      '<symbol path="a.ts" name="foo" kind="function" line="1" />',
    );
  });

  test('preserves attributes on stripped tags (e.g. note="...")', () => {
    const input =
      '<referenced-files>\n<file path="big.txt" note="File too large">contents</file>\n</referenced-files>';
    expect(stripInlineReferencedContent(input)).toBe(
      '<referenced-files>\n<file path="big.txt" note="File too large" />\n</referenced-files>',
    );
  });

  test('is a no-op on plain prompt text', () => {
    const input = 'just a regular prompt without any tags';
    expect(stripInlineReferencedContent(input)).toBe(input);
  });
});
