import { describe, expect, test } from 'bun:test';

import { detectLanguageLabel, pickLanguageLabel } from '@/lib/language-detection';

/** Top candidates VS Code's model gave for real command outputs. */
describe('pickLanguageLabel', () => {
  test('takes a confident guess that is clearly ahead', () => {
    // `sed -n 48,75p spec.md`
    expect(
      pickLanguageLabel([
        { languageId: 'md', confidence: 0.6 },
        { languageId: 'sql', confidence: 0.22 },
        { languageId: 'yaml', confidence: 0.07 },
      ]),
    ).toBe('md');
    // a Python script
    expect(
      pickLanguageLabel([
        { languageId: 'py', confidence: 0.51 },
        { languageId: 'hs', confidence: 0.04 },
      ]),
    ).toBe('py');
  });

  test('an expected language needs less, and takes the votes of its lookalike', () => {
    // the first lines of a note printed with `cat x.md`
    const note = [
      { languageId: 'md', confidence: 0.35 },
      { languageId: 'yaml', confidence: 0.08 },
    ];
    expect(pickLanguageLabel(note)).toBeNull();
    expect(pickLanguageLabel(note, ['md'])).toBe('md');
    // `sed -n 1,60p dev-instance.ts`
    const script = [
      { languageId: 'js', confidence: 0.64 },
      { languageId: 'ts', confidence: 0.36 },
    ];
    expect(pickLanguageLabel(script)).toBe('js');
    expect(pickLanguageLabel(script, ['ts'])).toBe('ts');
    expect(pickLanguageLabel(script, ['js', 'ts'])).toBe('js');
  });

  test('refuses a weak guess on plain output', () => {
    // `ls -la`
    expect(
      pickLanguageLabel([
        { languageId: 'bat', confidence: 0.42 },
        { languageId: 'csv', confidence: 0.33 },
      ]),
    ).toBeNull();
    // `git log --oneline`
    expect(
      pickLanguageLabel([
        { languageId: 'yaml', confidence: 0.45 },
        { languageId: 'py', confidence: 0.33 },
      ]),
    ).toBeNull();
  });

  test('refuses a confident guess with a close runner-up', () => {
    expect(
      pickLanguageLabel([
        { languageId: 'js', confidence: 0.55 },
        { languageId: 'ts', confidence: 0.4 },
      ]),
    ).toBeNull();
  });

  test('reads candidates in any order', () => {
    expect(
      pickLanguageLabel([
        { languageId: 'js', confidence: 0.03 },
        { languageId: 'json', confidence: 0.95 },
      ]),
    ).toBe('json');
  });

  test('has no guess without candidates', () => {
    expect(pickLanguageLabel([])).toBeNull();
  });
});

describe('detectLanguageLabel', () => {
  test('does not ask the model about a text too short to tell', async () => {
    expect(await detectLanguageLabel('ok\n')).toEqual({ kind: 'unsure' });
  });

  test('reports the model unavailable when its worker cannot run', async () => {
    // Under bun test the `?worker` import is a do-nothing class without postMessage.
    expect(await detectLanguageLabel('const answer: number = 42;\nexport { answer };\n')).toEqual({
      kind: 'unavailable',
    });
  });
});
