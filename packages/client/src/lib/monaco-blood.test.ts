import { beforeAll, describe, expect, test } from 'bun:test';

import { getMonacoLanguage } from '@/components/monaco-editor-dialog/editor-language';

import { BLOOD_LANGUAGE_ID, registerBloodLanguage } from './monaco-blood';

type Monaco = typeof import('monaco-editor');
let monaco: Pick<Monaco, 'editor' | 'languages'>;

beforeAll(async () => {
  monaco = await import('monaco-editor/editor/editor.api');
  registerBloodLanguage(monaco);
  // Tokenizers load lazily: the first call only asks for this one.
  monaco.editor.tokenize('', BLOOD_LANGUAGE_ID);
  await Promise.resolve();
});

/** Each token of the source as `text → type`, without the blank ones. */
function tokens(source: string): string[] {
  const lines = source.split('\n');
  return monaco.editor.tokenize(source, BLOOD_LANGUAGE_ID).flatMap((line, row) =>
    line.flatMap((token, i) => {
      const text = (lines[row] ?? '').slice(token.offset, line[i + 1]?.offset).trim();
      return text ? [`${text} → ${token.type.replace(/\.blood$/, '')}`] : [];
    }),
  );
}

describe('Blood in Monaco', () => {
  test('a .blood file opens as Blood, registered once', () => {
    registerBloodLanguage(monaco);
    expect(getMonacoLanguage('blood', 'tests/suite.blood')).toBe(BLOOD_LANGUAGE_ID);
    expect(monaco.languages.getLanguages().filter(({ id }) => id === 'blood')).toHaveLength(1);
  });

  test('keywords, types, numbers and comments', () => {
    const found = tokens('/// Doc\npub fn any_of(mut r: Rng, n: u64) { let x = 0xFFu8 }');
    expect(found).toContain('/// Doc → comment.doc');
    for (const word of ['pub', 'fn', 'mut', 'let']) expect(found).toContain(`${word} → keyword`);
    expect(found).toContain('any_of → identifier');
    expect(found).toContain('Rng → type.identifier');
    expect(found).toContain('u64 → type');
    expect(found).toContain('0xFFu8 → number.hex');
  });

  test('a contextual word is a keyword only where the language reads it as one', () => {
    expect(tokens('all { x }')).toContain('all → keyword');
    expect(tokens('let all = 1')).toContain('all → identifier');
    expect(tokens('job.all { x }')).toContain('all → identifier');
  });

  test('a string interpolates code and ends where it should', () => {
    const found = tokens('"a ${f({ 1 })} b $name" let');
    expect(found).toContain('1 → number');
    expect(found).toContain('b → string');
    expect(found).toContain('$name → variable');
    expect(found.at(-1)).toBe('let → keyword');
  });

  test('raw and block strings end at their own closing quotes', () => {
    expect(tokens('r#"a "b" $c"# let').at(-1)).toBe('let → keyword');
    expect(tokens('r"\\" let').at(-1)).toBe('let → keyword');
    expect(tokens('"""\n  say "hi"\n  """ let').at(-1)).toBe('let → keyword');
  });
});
