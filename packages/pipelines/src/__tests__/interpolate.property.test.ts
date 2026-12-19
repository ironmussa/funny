import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  interpolate,
  interpolateObject,
  TemplateInterpolationError,
  templateVariables,
} from '../yaml/interpolate.js';

const identArb = fc.stringMatching(/^[a-zA-Z_][a-zA-Z0-9_]{0,12}$/);
const plainTextArb = fc
  .string({ maxLength: 40 })
  .filter((s) => !s.includes('{') && !s.includes('}'));

describe('pipeline template interpolation properties', () => {
  test('plain text without mustache delimiters passes through unchanged without HTML escaping', () => {
    fc.assert(
      fc.property(plainTextArb, (text) => {
        expect(interpolate(text, {})).toBe(text);
        expect(interpolate(text, {}, { strict: true })).toBe(text);
        expect(templateVariables(text)).toEqual([]);
      }),
    );
  });

  test('substitutes arbitrary string values without HTML-escaping characters like <, >, &, "', () => {
    fc.assert(
      fc.property(
        identArb,
        fc.string({ maxLength: 60 }),
        plainTextArb,
        plainTextArb,
        (key, val, pre, post) => {
          const template = `${pre}{{${key}}}${post}`;
          const scope = { [key]: val };

          expect(templateVariables(template)).toEqual([key]);
          expect(interpolate(template, scope)).toBe(`${pre}${val}${post}`);
          expect(interpolate(template, scope, { strict: true })).toBe(`${pre}${val}${post}`);
        },
      ),
    );
  });

  test('strict mode throws TemplateInterpolationError when a referenced variable is missing', () => {
    fc.assert(
      fc.property(identArb, (key) => {
        const template = `prefix-{{${key}}}-suffix`;
        expect(() => interpolate(template, {}, { strict: true })).toThrow(
          TemplateInterpolationError,
        );
      }),
    );
  });

  test('interpolateObject preserves non-string primitives and interpolates nested strings', () => {
    fc.assert(
      fc.property(
        identArb,
        fc.string({ maxLength: 30 }),
        fc.integer(),
        fc.boolean(),
        (key, val, num, flag) => {
          const input = {
            nested: { msg: `hi {{${key}}}`, count: num, ok: flag, empty: null },
            list: [`item:{{${key}}}`, num],
          };
          const out = interpolateObject(input, { [key]: val }, { strict: true });
          expect(out).toEqual({
            nested: { msg: `hi ${val}`, count: num, ok: flag, empty: null },
            list: [`item:${val}`, num],
          });
        },
      ),
    );
  });
});
