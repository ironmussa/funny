import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { createFileFilter } from '../file-filter.js';
import {
  createSecretRedactor,
  RESERVED_SECRET_NAME_PREFIXES,
  SECRET_NAME_MAX_LENGTH,
  SECRET_NAME_PATTERN,
  SECRET_REDACTION_MIN_LENGTH,
  validateSecretDescription,
  validateSecretName,
} from '../project-secrets.js';

describe('project-secrets properties', () => {
  test('validateSecretName rejects every reserved prefix in any letter case', () => {
    const suffixArb = fc.stringMatching(/^[A-Za-z0-9_]{1,20}$/);

    fc.assert(
      fc.property(
        fc.constantFrom(...RESERVED_SECRET_NAME_PREFIXES),
        suffixArb,
        fc.boolean(),
        (prefix, suffix, lowercase) => {
          const candidate = `${lowercase ? prefix.toLowerCase() : prefix}${suffix}`;
          expect(validateSecretName(candidate)).toBe('reserved');
        },
      ),
    );
  });

  test('validateSecretName only accepts valid env-var shapes within max length', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 160 }), (name) => {
        const problem = validateSecretName(name);
        if (problem === null) {
          expect(name.length).toBeGreaterThan(0);
          expect(name.length).toBeLessThanOrEqual(SECRET_NAME_MAX_LENGTH);
          expect(SECRET_NAME_PATTERN.test(name)).toBe(true);
        }
      }),
    );
  });

  test('validateSecretDescription always rejects strings containing line breaks', () => {
    const breakCharArb = fc.constantFrom('\r', '\n', '\u2028', '\u2029');
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }),
        breakCharArb,
        fc.string({ maxLength: 40 }),
        (before, br, after) => {
          const problem = validateSecretDescription(`${before}${br}${after}`);
          expect(problem).not.toBeNull();
        },
      ),
    );
  });

  test('createSecretRedactor never leaves secret values (>= min length) in redacted output and is idempotent', () => {
    const secretNameArb = fc.stringMatching(/^APP_[A-Z0-9_]{1,12}$/);
    const secretValArb = fc
      .string({ minLength: SECRET_REDACTION_MIN_LENGTH, maxLength: 40 })
      .filter((v) => !v.includes('[secret:') && !v.includes('\n'));

    fc.assert(
      fc.property(
        secretNameArb,
        secretValArb,
        fc.string({ maxLength: 40 }),
        fc.string({ maxLength: 40 }),
        (name, value, prefix, suffix) => {
          const redact = createSecretRedactor([{ name, value }]);
          const input = `${prefix}${value}${suffix}`;
          const once = redact(input);

          expect(once.includes(value)).toBe(false);
          expect(once.includes(`[secret:${name}]`)).toBe(true);
          expect(redact(once)).toBe(once);
        },
      ),
    );
  });
});

describe('file-filter properties', () => {
  const globCharArb = fc.constantFrom(
    'a',
    'b',
    '/',
    '.',
    '*',
    '?',
    '{',
    '}',
    ',',
    '!',
    '[',
    ']',
    '(',
    ')',
    '+',
    '^',
    '$',
    '\\',
    ' ',
  );
  const adversarialFilterArb = fc.oneof(
    fc.string({ maxLength: 40 }),
    fc.array(globCharArb, { maxLength: 24 }).map((chars) => chars.join('')),
  );

  test('createFileFilter never throws on arbitrary/malformed glob syntax and returns deterministic booleans', () => {
    fc.assert(
      fc.property(
        adversarialFilterArb,
        fc.string({ maxLength: 60 }),
        fc.boolean(),
        (filter, path, caseSensitive) => {
          const matcher = createFileFilter(filter, caseSensitive);
          if (matcher !== null) {
            const first = matcher(path);
            const second = matcher(path);
            expect(typeof first).toBe('boolean');
            expect(first).toBe(second);
          }
        },
      ),
    );
  });

  test('negating a term always excludes every path that the positive term matches', () => {
    const simpleTermArb = fc.stringMatching(/^[a-z0-9._-]{1,12}$/);
    const pathArb = fc
      .array(fc.stringMatching(/^[a-z0-9._-]{1,10}$/), { minLength: 1, maxLength: 4 })
      .map((parts) => parts.join('/'));

    fc.assert(
      fc.property(simpleTermArb, pathArb, fc.boolean(), (term, path, caseSensitive) => {
        const include = createFileFilter(term, caseSensitive)!;
        const exclude = createFileFilter(`!${term}`, caseSensitive)!;
        const both = createFileFilter(`${term}, !${term}`, caseSensitive)!;

        expect(exclude(path)).toBe(!include(path));
        expect(both(path)).toBe(false);
      }),
    );
  });
});
