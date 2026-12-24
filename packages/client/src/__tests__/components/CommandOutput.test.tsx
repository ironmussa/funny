import { describe, expect, test } from 'bun:test';

import { render, waitFor } from '@testing-library/react';

import { CommandOutput } from '@/components/tool-cards/CommandOutput';

const SPEC =
  '### Requirement: Every turn ends\n\n- **WHEN** a turn ends\n- **THEN** it is stored\n';

describe('CommandOutput', () => {
  test('highlights a file printed with sed in the language of its extension', async () => {
    const { container } = render(
      <CommandOutput command="cd /repo; sed -n 48,75p openspec/specs/x/spec.md" output={SPEC} />,
    );
    await waitFor(() => expect(container.querySelector('code.language-md')).not.toBeNull());
  });

  test('highlights a file printed with Get-Content', async () => {
    const { container } = render(
      <CommandOutput command="Get-Content package.json" output={'{\n  "name": "x"\n}\n'} />,
    );
    await waitFor(() => expect(container.querySelector('code.language-json')).not.toBeNull());
  });

  test('gives each part of a chained output its own language, and keeps its text', async () => {
    const json = '{\n  "name": "perf",\n  "ports": { "server": 5040 }\n}\n';
    const list = 'android\nclaude-cli\nclone-url\n';
    const output = SPEC + json + list;
    const { container } = render(
      <CommandOutput command="cat spec.md; bun run plan --print 2>&1; ls ~/.dev" output={output} />,
    );
    await waitFor(() => expect(container.querySelector('code.language-markdown')).not.toBeNull());
    expect(container.querySelector('code.language-json')?.textContent).toBe(json);
    const blocks = [...container.querySelectorAll('pre')].slice(1);
    expect(blocks.map((block) => block.textContent).join('')).toBe(output);
    expect(blocks.at(-1)?.textContent).toBe(list);
    expect(blocks.at(-1)?.querySelector('code')).toBeNull();
  });
});
