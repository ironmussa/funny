// The check of `.funny/automations/untranslated-texts.yaml`: the texts of the client
// that a person who chose Spanish or Portuguese reads in English, one line of JSON each.
//
//   bun scripts/untranslated-texts.ts
//
// Four kinds of finding:
//   missing-translation:<key>       English has the key and another language does not
//   other-placeholders:<key>        a translation whose {{values}} are not the English ones
//   text-without-key:<section>      `t()` asks for keys no file has: it shows its default, or the key
//   text-in-code:<file>             a sentence written in the JSX, outside `t()`
//
// It reads the code as text, so a sentence put together in a variable is not seen.
// Fails when a language file cannot be read.

import { readFileSync } from 'node:fs';

import { git } from './lib/git-history';

const CLIENT = 'packages/client/src';
const LANGUAGES = ['es', 'pt'];
const NOT_SHIPPED = /\/__tests__\/|\.(?:test|stories)\.tsx?$/;
const MAX_KEYS = 40;
const MAX_TEXTS = 8;

/** i18next adds one of these to a key that depends on a count. */
const PLURALS = ['', '_zero', '_one', '_two', '_few', '_many', '_other'];

const KEY = /\bt\(\s*(['"])([\w-]+(?:\.[\w-]+)+)\1/g;
/** Two words or more between tags, or in an attribute that is read to a person. */
const JSX_TEXT = />\s*([A-Z][a-z]+(?: [\w',.:()-]+)+[.?!…]?)\s*<\/?[\w>]/g;
const READ_ATTRIBUTE = /\s(?:aria-label|placeholder|title|label|alt)="([A-Z][a-z]+ [^"]+)"/g;

interface Texts {
  [key: string]: string | Texts;
}

const isText = (value: string | Texts): value is string => typeof value === 'string';

/** Every text of a language file by its whole key, `section.name`. */
export const flatTexts = (texts: Texts, prefix = ''): Map<string, string> =>
  new Map(
    Object.entries(texts).flatMap(([key, value]): [string, string][] =>
      isText(value) ? [[prefix + key, value]] : [...flatTexts(value, `${prefix}${key}.`)],
    ),
  );

const placeholders = (text: string) =>
  [...new Set([...text.matchAll(/\{\{\s*([\w.]+)/g)].map(([, name]) => name))].sort().join();

/** What the other languages lack of the English file, or have with other values. */
export function languageFindings(
  english: ReadonlyMap<string, string>,
  others: ReadonlyMap<string, ReadonlyMap<string, string>>,
): string[] {
  const languagesWhere = (isWrong: (texts: ReadonlyMap<string, string>) => boolean) =>
    [...others].flatMap(([language, texts]) => (isWrong(texts) ? [language] : []));
  return [...english].flatMap(([key, text]) => {
    const missing = languagesWhere((texts) => !texts.has(key));
    const different = languagesWhere((texts) => {
      const translated = texts.get(key);
      return translated !== undefined && placeholders(translated) !== placeholders(text);
    });
    const english200 = text.slice(0, 200);
    return [
      ...(missing.length > 0
        ? [{ id: `missing-translation:${key}`, languages: missing, english: english200 }]
        : []),
      ...(different.length > 0
        ? [{ id: `other-placeholders:${key}`, languages: different, english: english200 }]
        : []),
    ].map((finding) => JSON.stringify(finding));
  });
}

export interface Source {
  file: string;
  text: string;
}

/** The keys the code asks for that no file has, by the first part of the key. */
export function keyFindings(sources: readonly Source[], english: ReadonlySet<string>): string[] {
  const files = new Map<string, Set<string>>();
  for (const { file, text } of sources) {
    for (const [, , key = ''] of text.matchAll(KEY)) {
      if (PLURALS.some((plural) => english.has(key + plural))) continue;
      files.set(key, (files.get(key) ?? new Set()).add(file));
    }
  }
  const sections = Map.groupBy([...files.keys()].sort(), (key) => key.split('.')[0] ?? '');
  return [...sections]
    .sort(([a, one], [b, other]) => other.length - one.length || a.localeCompare(b))
    .map(([section, keys]) =>
      JSON.stringify({
        id: `text-without-key:${section}`,
        count: keys.length,
        keys: keys.slice(0, MAX_KEYS),
        files: new Set(keys.flatMap((key) => [...(files.get(key) ?? [])])).size,
      }),
    );
}

/** The sentences written in the JSX of each file, the file with most first. */
export function codeFindings(sources: readonly Source[]): string[] {
  return sources
    .filter(({ file }) => file.endsWith('.tsx'))
    .flatMap(({ file, text }) => {
      const found = [JSX_TEXT, READ_ATTRIBUTE].flatMap((pattern) =>
        [...text.matchAll(pattern)].map(([, sentence = '']) => sentence),
      );
      const texts = [...new Set(found)];
      return texts.length > 0 ? [{ file, texts }] : [];
    })
    .sort((a, b) => b.texts.length - a.texts.length || a.file.localeCompare(b.file))
    .map(({ file, texts }) =>
      JSON.stringify({
        id: `text-in-code:${file}`,
        count: texts.length,
        texts: texts.slice(0, MAX_TEXTS).map((text) => text.slice(0, 120)),
      }),
    );
}

if (import.meta.main) {
  const textsOf = (language: string) => {
    const file = `${CLIENT}/locales/${language}/translation.json`;
    const texts = flatTexts(JSON.parse(readFileSync(file, 'utf8')));
    if (texts.size === 0) throw new Error(`${file} has no text`);
    return texts;
  };
  const english = textsOf('en');
  const others = new Map(LANGUAGES.map((language) => [language, textsOf(language)]));
  const files = git('ls-files', '--', CLIENT).split('\n');
  const sources = files
    .filter((file) => /\.tsx?$/.test(file) && !NOT_SHIPPED.test(file))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  if (!sources.some(({ text }) => text.match(KEY))) throw new Error('no file of the client uses t');
  for (const finding of [
    ...languageFindings(english, others),
    ...keyFindings(sources, new Set(english.keys())),
    ...codeFindings(sources),
  ]) {
    console.log(finding);
  }
}
