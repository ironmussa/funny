/**
 * The Blood language (`.blood`) for Monaco, which ships no grammar for it.
 * Code blocks and diffs use highlight.js instead (`vendor/highlightjs-blood`):
 * the two engines cannot share a grammar, so a new keyword goes in both.
 */
import type { languages } from 'monaco-editor';

export const BLOOD_LANGUAGE_ID = 'blood';

/** Structural subset of the `monaco` namespace that registering needs. */
interface MonacoWithLanguages {
  languages: Pick<
    typeof languages,
    'getLanguages' | 'register' | 'setMonarchTokensProvider' | 'setLanguageConfiguration'
  >;
}

const ESCAPE = /\\(?:x[0-9a-fA-F]{2}|u\{\+?[0-9a-fA-F]+\}|[^xu])/;

const BLOOD_MONARCH: languages.IMonarchLanguage = {
  defaultToken: '',
  // Never names. Every other word of the language can be one: see `contextual`.
  keywords: [
    ...['namespace', 'priv', 'fn', 'struct', 'enum', 'const', 'test', 'requires', 'ensures'],
    ...['mut', 'move', 'let', 'if', 'else', 'match', 'loop', 'for', 'recur', 'continue'],
    ...['while', 'return', 'break', 'region', 'true', 'false', 'self'],
  ],
  scalars: [
    ...['bool', 'str', 'u8', 'u16', 'u32', 'u64', 'i8', 'i16', 'i32', 'i64'],
    ...['f16', 'f32', 'f64'],
  ],
  integerSuffix: /(?:[ui](?:8|16|32|64))?/,
  tokenizer: {
    root: [{ include: '@code' }],
    code: [
      [/^#!.*$/, 'comment'],
      [/\/\/\/.*$/, 'comment.doc'],
      [/\/\/.*$/, 'comment'],
      [/@#?[A-Za-z_][\w.]*/, 'annotation'],
      { include: '@strings' },
      [/r#[A-Za-z_]\w*/, 'identifier'],
      { include: '@numbers' },
      [/\.\.[.=]?/, 'operator'],
      // After a dot every word is a name.
      [/(\.)([a-z_]\w*)/, ['delimiter', 'identifier']],
      { include: '@contextual' },
      [
        /[a-z_]\w*/,
        { cases: { '@keywords': 'keyword', '@scalars': 'type', '@default': 'identifier' } },
      ],
      [/Self\b/, 'keyword'],
      [/[A-Z]\w*/, 'type.identifier'],
      [/\$[A-Za-z_]\w*/, 'variable'],
      [/[{}()[\]]/, '@brackets'],
      [/[-+*/%&|^!~=<>?]+/, 'operator'],
      [/[,;:.]/, 'delimiter'],
    ],
    // Words that are keywords only by what follows them.
    contextual: [
      [/pub(?=\s+[A-Za-z_@])/, 'keyword'],
      [/(?:linear|copy)(?=\s+(?:struct|enum)\b)/, 'keyword'],
      [/shareable(?=\s+(?:extern|service)\b)/, 'keyword'],
      [/extern(?=\s+service\b)/, 'keyword'],
      [/prop(?=\s+")/, 'keyword'],
      [/(?:service|layer|bundle|trait|type|default)(?=\s+[A-Za-z_][\w.]*\s*[<{(:=])/, 'keyword'],
      [/impl(?=<|\s+[A-Za-z_])/, 'keyword'],
      [/(?:is|in|as|where)(?=\s+[\w"'$.([!~|-])/, 'keyword'],
      [/(?:from|fails)(?=\s*\{|\s+[A-Za-z_])/, 'keyword'],
      [/(?:needs|catch|provide|scope|fork|all|race_ok|race|quote)(?=\s*\{)/, 'keyword'],
      [/scope(?=\s*\(\s*max_concurrency\b)/, 'keyword'],
      [/with_timeout(?=\s*\()/, 'keyword'],
      [/(?:view|dyn)(?=\s+[A-Za-z_$([|])/, 'keyword'],
      [
        /(?:assert|fail|try|defer|errdefer)(?=\(|\s+(?!(?:in|is|as|else|catch)\b)[\w"'$.([{!~|])/,
        'keyword',
      ],
      [/(?:simd|buf)(?=<)/, 'type'],
    ],
    numbers: [
      [/0[xX][0-9a-fA-F_]+@integerSuffix/, 'number.hex'],
      [/0[oO][0-7_]+@integerSuffix/, 'number.octal'],
      [/0[bB][01_]+@integerSuffix/, 'number.binary'],
      [/\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?(?:f32|f64|@integerSuffix)/, 'number'],
    ],
    strings: [
      [/r"/, 'string', '@rawString'],
      [/r(#+)"/, { token: 'string', next: '@hashedRawString.$1' }],
      [/"""(?=\s*$)/, 'string', '@blockString'],
      [/[bc]"/, 'string', '@byteString'],
      [/"/, 'string', '@string'],
      [/'(?:\\(?:x[0-9a-fA-F]{2}|u\{\+?[0-9a-fA-F]+\}|.)|[^'\\])'/, 'string'],
    ],
    rawString: [
      [/[^"]+/, 'string'],
      [/"/, 'string', '@pop'],
    ],
    hashedRawString: [
      [/[^"]+/, 'string'],
      [
        /"(#+)/,
        {
          cases: { '$1==$S2': { token: 'string', next: '@pop' }, '@default': { token: 'string' } },
        },
      ],
      [/"/, 'string'],
    ],
    byteString: [
      [/[^"\\]+/, 'string'],
      [ESCAPE, 'string.escape'],
      [/\\/, 'string'],
      [/"/, 'string', '@pop'],
    ],
    string: [[/"/, 'string', '@pop'], { include: '@formatted' }],
    blockString: [[/^\s*"""/, 'string', '@pop'], { include: '@formatted' }, [/"/, 'string']],
    // What a string that interpolates holds.
    formatted: [
      [/[^"\\$]+/, 'string'],
      [ESCAPE, 'string.escape'],
      [/\$\$/, 'string.escape'],
      [/\$\{/, 'delimiter', '@interpolation'],
      [/\$[A-Za-z_]\w*/, 'variable'],
      [/[\\$]/, 'string'],
    ],
    interpolation: [
      [/\{/, 'delimiter', '@interpolation'],
      [/\}/, 'delimiter', '@pop'],
      { include: '@code' },
    ],
  },
};

const CONFIGURATION: languages.LanguageConfiguration = {
  comments: { lineComment: '//' },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"', notIn: ['string'] },
  ],
  indentationRules: { increaseIndentPattern: /\{\s*$/, decreaseIndentPattern: /^\s*\}/ },
};

/** Registers Blood in Monaco, once: languages are global to the page. */
export function registerBloodLanguage(monaco: MonacoWithLanguages): void {
  if (monaco.languages.getLanguages().some(({ id }) => id === BLOOD_LANGUAGE_ID)) return;
  monaco.languages.register({ id: BLOOD_LANGUAGE_ID, extensions: ['.blood'], aliases: ['Blood'] });
  monaco.languages.setMonarchTokensProvider(BLOOD_LANGUAGE_ID, BLOOD_MONARCH);
  monaco.languages.setLanguageConfiguration(BLOOD_LANGUAGE_ID, CONFIGURATION);
}
