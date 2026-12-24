import { describe, expect, test } from 'bun:test';

import { parseCommandChain } from '@/components/tool-cards/command-parts';
import {
  type DetectLanguage,
  resolveSegments,
  splitOutput,
} from '@/components/tool-cards/output-segments';

const MD = `---
name: grid-jank
description: Stutter
---

Six commits landed, and the column no longer stutters.

**Why:** the user saw it.
`;
const JSON_BLOCK = '{\n  "name": "perf",\n  "url": "https://localhost:5209"\n}\n';
const LIST = 'android\nclaude-cli\nclone-url\ndesktop\n';
const TS = `/**
 * Starts an instance:
 *
 *   bun run dev:instance                 # named after the folder
 *   bun run dev:instance --print         # show the plan
 */
import { existsSync } from 'node:fs';

const PORT_SCAN = 200;
`;
const FREE = `               total        used        free
Mem:              30          15           5
20
`;

/** Stands in for the model: sure about code, unsure about anything else. */
const detect: DetectLanguage = async (text) =>
  /^(?:import|const) /m.test(text) ? 'typescript' : 'plaintext';

async function segment(command: string, output: string, languages: string[]) {
  const chain = parseCommandChain(command);
  if (!chain) throw new Error('not a chain');
  const pieces = splitOutput(output, chain.markers);
  return resolveSegments(pieces, chain.hints, languages, detect);
}

describe('parseCommandChain', () => {
  test('is null for one command, a pipe, or separators inside quotes and heredocs', () => {
    expect(parseCommandChain('cat a.md | head -5')).toBeNull();
    expect(parseCommandChain('cat a.md |\n  head -5')).toBeNull();
    expect(parseCommandChain(`rg "a; b && c" 'd\n e'`)).toBeNull();
    expect(parseCommandChain("python3 - <<'E'\na = 1; b\nc\nE")).toBeNull();
    expect(parseCommandChain('echo $(a; b)')).toBeNull();
  });

  test('keeps the commands that print', () => {
    const chain = parseCommandChain(
      "cd /repo && X=1; cat > /tmp/q.ts <<'E'\nls; ls\nE\nbun /tmp/q.ts 2>&1 # don't\nsed -n 1,9p a.ts",
    );
    expect(chain?.printing).toEqual(['bun /tmp/q.ts 2>&1', 'sed -n 1,9p a.ts']);
    expect(chain?.hints).toEqual(['ts']);
  });

  test('reads the files and the marker lines', () => {
    const chain = parseCommandChain('cat x.md b.tsx; echo "--- log"; echo "== $f"; echo "# $f"');
    expect(chain?.hints).toEqual(['md', 'ts']);
    expect(chain?.markers).toEqual([
      { text: '--- log', prefix: false },
      { text: '==', prefix: true },
    ]);
  });
});

describe('output segments', () => {
  test('separates the outputs of chained commands without changing the text', async () => {
    const output = MD + JSON_BLOCK + LIST + TS + FREE;
    const segments = await segment(
      'cat x.md; bun run dev --print; ls ~/.dev; sed -n 1,9p a.ts; free -g; nproc',
      output,
      ['markdown', 'typescript'],
    );
    expect(segments).toEqual([
      { text: MD, language: 'markdown' },
      { text: JSON_BLOCK, language: 'json' },
      { text: LIST, language: null },
      { text: TS, language: 'typescript' },
      { text: FREE, language: null },
    ]);
  });

  test('cuts at the lines echoed between two outputs, and tells a diff', async () => {
    const diff = 'diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n';
    const segments = await segment(
      'git diff; echo "--- log"; git log',
      `${diff}--- log\nabc one\n`,
      [],
    );
    expect(segments).toEqual([
      { text: diff, language: 'diff' },
      { text: '--- log\nabc one\n', language: null },
    ]);
  });

  test('a language no command prints is not believed', async () => {
    const log = 'const x is not defined\nimport failed\n';
    expect(await segment('bun a; bun b', log, [])).toEqual([{ text: log, language: null }]);
  });

  test('leaves the JSON and lists inside a fenced block to its Markdown', async () => {
    const text = `# Title\n\n\`\`\`json\n${JSON_BLOCK}\`\`\`\n`;
    expect(await segment('cat a.md; true; ls', text, ['markdown'])).toEqual([
      { text, language: 'markdown' },
    ]);
  });
});
