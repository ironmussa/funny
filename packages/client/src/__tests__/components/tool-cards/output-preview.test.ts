import { describe, expect, test } from 'bun:test';

import { parseMcpResult } from '@/components/tool-cards/mcp-tool';
import { errorPreview } from '@/components/tool-cards/output-preview';

describe('errorPreview', () => {
  test.each([
    ['action-failed: Navigation failed\nmore', 'action-failed: Navigation failed'],
    ['Error: Failed to interact', 'Error: Failed to interact'],
    ['<tool_use_error>File not found.</tool_use_error>', 'File not found.'],
  ])('shows what went wrong: %s', (output, line) => {
    expect(errorPreview(output)).toBe(line);
  });

  test.each(['200', 'URL: http://localhost:5299/login', '[\n  1\n]', 'Errors fixed', ''])(
    'shows nothing of a result that is not an error: %s',
    (output) => {
      expect(errorPreview(output)).toBeNull();
    },
  );

  test('an error envelope shows its text whatever it says', () => {
    const output = JSON.stringify({ content: [{ type: 'text', text: 'boom' }], isError: true });
    expect(errorPreview(output, parseMcpResult(output))).toBe('boom');
  });
});
