import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { parseWorkflowYaml } from '../parse.js';
import { normalizePromptPath } from '../prompt-files.js';

describe('workflows/prompt-files normalizePromptPath properties', () => {
  const safeSegArb = fc
    .stringMatching(/^[a-zA-Z0-9._-]{1,16}$/)
    .filter((s) => s !== '.' && s !== '..');

  test('valid relative paths normalize idempotently without .., backslashes, or leading /', () => {
    fc.assert(
      fc.property(fc.array(safeSegArb, { minLength: 1, maxLength: 5 }), (segs) => {
        const raw = segs.join('/');
        const res = normalizePromptPath(raw);
        expect('path' in res).toBe(true);
        if ('path' in res) {
          expect(res.path.startsWith('/')).toBe(false);
          expect(res.path.includes('\\')).toBe(false);
          expect(res.path.split('/').includes('..')).toBe(false);
          expect(normalizePromptPath(res.path)).toEqual(res);
        }
      }),
    );
  });

  test('rejects absolute paths, Windows drives, backslashes, and .. traversal', () => {
    fc.assert(
      fc.property(fc.array(safeSegArb, { minLength: 2, maxLength: 4 }), (segs) => {
        expect('error' in normalizePromptPath(`/${segs.join('/')}`)).toBe(true);
        expect('error' in normalizePromptPath(`C:/${segs.join('/')}`)).toBe(true);
        expect('error' in normalizePromptPath(segs.join('\\'))).toBe(true);
        expect('error' in normalizePromptPath(`../${segs.join('/')}`)).toBe(true);
        expect('error' in normalizePromptPath(`${segs.join('/')}/..`)).toBe(true);
      }),
    );
  });

  test('never throws on arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (raw) => {
        const res = normalizePromptPath(raw);
        expect('path' in res || 'error' in res).toBe(true);
      }),
    );
  });
});

describe('workflows/parseWorkflowYaml properties', () => {
  test('never throws on arbitrary YAML/text inputs', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (raw) => {
        const result = parseWorkflowYaml(raw);
        expect(typeof result.ok).toBe('boolean');
      }),
    );
  });
});
