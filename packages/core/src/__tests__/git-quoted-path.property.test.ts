import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { unquoteGitPath } from '../git/quoted-path.js';

const C_REVERSE_ESCAPES = new Map<number, string>([
  [0x07, '\\a'],
  [0x08, '\\b'],
  [0x09, '\\t'],
  [0x0a, '\\n'],
  [0x0b, '\\v'],
  [0x0c, '\\f'],
  [0x0d, '\\r'],
  [0x22, '\\"'],
  [0x5c, '\\\\'],
]);

/**
 * Mirrors git's `core.quotePath = true` encoder: wraps in double quotes and
 * escapes control chars, `"`, `\`, and non-ASCII UTF-8 bytes as 3-digit octal.
 */
function quoteGitPath(path: string): string {
  const bytes = new TextEncoder().encode(path);
  let out = '"';
  for (const byte of bytes) {
    const cEsc = C_REVERSE_ESCAPES.get(byte);
    if (cEsc) {
      out += cEsc;
    } else if (byte < 0x20 || byte >= 0x7f) {
      out += `\\${byte.toString(8).padStart(3, '0')}`;
    } else {
      out += String.fromCharCode(byte);
    }
  }
  return `${out}"`;
}

describe('unquoteGitPath properties', () => {
  test('round-trips arbitrary Unicode strings through git core.quotePath encoding', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (path) => {
        // Filter out lone UTF-16 surrogates, which UTF-8 TextEncoder replaces with U+FFFD.
        const utf8Clean = new TextDecoder().decode(new TextEncoder().encode(path));
        expect(unquoteGitPath(quoteGitPath(utf8Clean))).toBe(utf8Clean);
      }),
    );
  });

  test('leaves any string not wrapped in double quotes unchanged', () => {
    fc.assert(
      fc.property(
        fc
          .string({ maxLength: 80 })
          .filter((s) => !(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))),
        (raw) => {
          expect(unquoteGitPath(raw)).toBe(raw);
        },
      ),
    );
  });

  test('never throws on arbitrary raw inputs', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (raw) => {
        expect(typeof unquoteGitPath(raw)).toBe('string');
      }),
    );
  });
});
