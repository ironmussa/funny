import { describe, expect, test } from 'bun:test';

import { fenceBareJsonBlocks, prettyJsonFence } from '@/lib/pretty-json';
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

describe('fenceBareJsonBlocks', () => {
  test('wraps standalone unfenced JSON paragraphs in a json code fence', () => {
    const markdown = 'Four hunters are still running.\n\n{"units":[{"id":1}]}';
    expect(fenceBareJsonBlocks(markdown)).toBe(
      'Four hunters are still running.\n\n```json\n{\n  "units": [\n    {\n      "id": 1\n    }\n  ]\n}\n```',
    );
  });

  test('wraps a bare JSON line even without a blank line before it', () => {
    const markdown = 'Result:\n{"type":"api-result","ok":true}';
    expect(fenceBareJsonBlocks(markdown)).toBe(
      'Result:\n```json\n{\n  "type": "api-result",\n  "ok": true\n}\n```',
    );
  });

  test('uses a longer fence when JSON string values contain triple backticks', () => {
    const markdown = '{"snippet":"```ts\\nconst x = 1;\\n```"}';
    expect(fenceBareJsonBlocks(markdown)).toBe(
      '````json\n{\n  "snippet": "```ts\\nconst x = 1;\\n```"\n}\n````',
    );
  });

  test('still fences malformed bare JSON objects instead of spilling them into prose', () => {
    const malformed = '{"units":[{"id":1}}]}';
    expect(fenceBareJsonBlocks(malformed)).toBe(`\`\`\`json\n${malformed}\n\`\`\``);
  });

  test('leaves prose, empty containers, and footnote-like arrays untouched', () => {
    expect(fenceBareJsonBlocks('Here is {"a":1} inline.')).toBe('Here is {"a":1} inline.');
    expect(fenceBareJsonBlocks('{}\n\n[]\n\n[1]')).toBe('{}\n\n[]\n\n[1]');
    expect(fenceBareJsonBlocks('{ not json }')).toBe('{ not json }');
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

  test('fences bare JSON in prose without touching non-json code fences', () => {
    const markdown = '```ts\n{"a":1}\n```\n\n{"units":[{"id":1}]}';
    const segments = splitSatteriMarkdownSegments(markdown, () => false);
    expect(segments.map((s) => (s.type === 'html' ? s.markdown : '')).join('')).toBe(
      '```ts\n{"a":1}\n```\n\n```json\n{\n  "units": [\n    {\n      "id": 1\n    }\n  ]\n}\n```',
    );
  });
});
