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
});
