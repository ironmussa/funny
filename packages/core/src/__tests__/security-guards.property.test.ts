import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'os';
import { basename, isAbsolute, resolve } from 'path';

import * as fc from 'fast-check';

import { isPathUnder, resolveRepoRelativePath, sanitizePath } from '../git/path-validation.js';
import { isSafeGitRefArg } from '../git/ref-guard.js';

const BASE_DIR = resolve(tmpdir(), 'core-pbt-security-base');
const BASE_NAME = basename(BASE_DIR);

const pathSegmentArb = fc.oneof(
  fc.constant('..'),
  fc.constant('.'),
  fc.constant(''),
  fc.constant('\0'),
  fc.constant(`${BASE_NAME}-sibling`),
  fc.string({ maxLength: 16 }),
);

const adversarialPathArb = fc.oneof(
  fc.string({ maxLength: 80 }),
  fc.array(pathSegmentArb, { minLength: 1, maxLength: 6 }).map((parts) => parts.join('/')),
  fc.array(pathSegmentArb, { minLength: 1, maxLength: 6 }).map((parts) => `/${parts.join('/')}`),
);

describe('git ref-guard properties', () => {
  test('never accepts option-shaped, empty, overlong, whitespace, or control-char refs', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 1200 }), (raw) => {
        const safe = isSafeGitRefArg(raw);
        if (safe) {
          expect(raw.length).toBeGreaterThan(0);
          expect(raw.length).toBeLessThanOrEqual(1024);
          expect(raw.startsWith('-')).toBe(false);
          // eslint-disable-next-line no-control-regex
          expect(/[\s\x00-\x1f\x7f]/.test(raw)).toBe(false);
        }
      }),
    );
  });

  test('always rejects any string prefixed with "-"', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (suffix) => {
        expect(isSafeGitRefArg(`-${suffix}`)).toBe(false);
      }),
    );
  });

  test('accepts safe non-empty ref strings up to 1024 chars', () => {
    const safeFirstChar = fc.constantFrom(
      ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'.split(''),
    );
    const safeChar = fc.constantFrom(
      ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._/-@~^'.split(''),
    );
    const safeRefArb = fc
      .tuple(safeFirstChar, fc.array(safeChar, { maxLength: 100 }))
      .map(([first, rest]) => first + rest.join(''));

    fc.assert(
      fc.property(safeRefArb, (ref) => {
        expect(isSafeGitRefArg(ref)).toBe(true);
      }),
    );
  });
});

describe('path-validation properties', () => {
  test('sanitizePath never allows escaping BASE_DIR or accepting null bytes', () => {
    fc.assert(
      fc.property(adversarialPathArb, (userPath) => {
        const result = sanitizePath(BASE_DIR, userPath);
        if (userPath.includes('\0')) {
          expect(result.isErr()).toBe(true);
          return;
        }
        if (result.isOk()) {
          expect(isPathUnder(result.value, BASE_DIR)).toBe(true);
          expect(result.value.includes('\0')).toBe(false);
        }
      }),
    );
  });

  test('sanitizePath always rejects sibling-prefix escapes', () => {
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 20 })
          .filter((s) => !s.includes('/') && !s.includes('\\') && !s.includes('\0')),
        (suffix) => {
          const escapePath = `../${BASE_NAME}-${suffix}/secret.txt`;
          expect(sanitizePath(BASE_DIR, escapePath).isErr()).toBe(true);
        },
      ),
    );
  });

  test('resolveRepoRelativePath always returns a non-empty relative path contained in BASE_DIR', () => {
    fc.assert(
      fc.property(adversarialPathArb, (userPath) => {
        const result = resolveRepoRelativePath(BASE_DIR, userPath);
        if (result.isOk()) {
          const rel = result.value;
          expect(rel.length).toBeGreaterThan(0);
          expect(rel.includes('\0')).toBe(false);
          expect(isAbsolute(rel)).toBe(false);
          expect(rel.split(/[\\/]/).includes('..')).toBe(false);
          expect(isPathUnder(resolve(BASE_DIR, rel), BASE_DIR)).toBe(true);
        }
      }),
    );
  });
});
