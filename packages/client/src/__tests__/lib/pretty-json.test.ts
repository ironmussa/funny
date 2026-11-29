import { describe, expect, test } from 'bun:test';

import { prettyJsonFence } from '@/lib/pretty-json';
import { splitSatteriMarkdownSegments } from '@/lib/satteri-markdown-segments';

describe('prettyJsonFence', () => {
  test('indents one-line JSON in an unlabeled or json fence', () => {
    const source = '{ "decision": "needs_info", "questions": ["a", "b"] }\n';
    const expected = '{\n  "decision": "needs_info",\n  "questions": [\n    "a",\n    "b"\n  ]\n}';
    expect(prettyJsonFence('', source)).toBe(expected);
    expect(prettyJsonFence('json', source)).toBe(expected);
    expect(prettyJsonFence('JSONC', '[1,2]')).toBe('[\n  1,\n  2\n]');
  });

  test('leaves everything else alone', () => {
    expect(prettyJsonFence('ts', '{ "a": 1 }')).toBeNull();
    expect(prettyJsonFence('json', '{\n  "a": 1\n}')).toBeNull();
    expect(prettyJsonFence('', '{ "a": ')).toBeNull();
    expect(prettyJsonFence('', '{ hola }')).toBeNull();
    expect(prettyJsonFence('json', '42')).toBeNull();
  });
});

describe('splitSatteriMarkdownSegments with one-line JSON', () => {
  test('rewrites the fence as indented json', () => {
    const segments = splitSatteriMarkdownSegments(
      ['before', '', '```', '{"decision":"needs_info"}', '```', ''].join('\n'),
      () => false,
    );
    expect(segments.map((s) => (s.type === 'html' ? s.markdown : '')).join('')).toBe(
      'before\n\n```json\n{\n  "decision": "needs_info"\n}\n```\n',
    );
  });

  test('keeps a fence that is not JSON untouched', () => {
    const markdown = '```\n{ not json }\n```\n';
    const segments = splitSatteriMarkdownSegments(markdown, () => false);
    expect(segments.map((s) => (s.type === 'html' ? s.markdown : '')).join('')).toBe(markdown);
  });
});
