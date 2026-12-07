import { describe, expect, test } from 'bun:test';

import { prettyJsonText } from '@/components/tool-cards/use-detected-language';

describe('prettyJsonText', () => {
  test('indents a one-line JSON object or array', () => {
    expect(prettyJsonText('{"a":1,"b":[2]}')).toBe('{\n  "a": 1,\n  "b": [\n    2\n  ]\n}');
    expect(prettyJsonText('  [1,2]\n')).toBe('[\n  1,\n  2\n]');
  });

  test('leaves anything else to the language model', () => {
    expect(prettyJsonText('42')).toBeNull();
    expect(prettyJsonText('"text"')).toBeNull();
    expect(prettyJsonText('{ not json }')).toBeNull();
    expect(prettyJsonText('[INFO] started {pid}')).toBeNull();
    expect(prettyJsonText('')).toBeNull();
  });
});
