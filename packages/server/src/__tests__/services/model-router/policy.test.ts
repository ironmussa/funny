import { describe, expect, test } from 'bun:test';

import { DEFAULT_MODEL, isModelForProvider } from '@funny/shared/models';

import { calibrate, classifierWindow } from '../../../services/model-router/classifier-input.js';
import {
  chooseTier,
  isContinuation,
  modelOfTier,
  tierOfModel,
} from '../../../services/model-router/policy.js';

const easy = { tier: 'efficient', difficulty: 0.01 } as const;
const ordinary = { tier: 'efficient', difficulty: 0.2 } as const;
const hard = { tier: 'capable', difficulty: 0.9 } as const;

describe('chooseTier', () => {
  test.each([
    'corrige el typo en el README',
    'cambia el color del botón a azul',
    'rename getUser to fetchUser',
    'bump the version to 1.2.3',
    'haz commit',
    'corre los tests',
    'añade un comentario a esta función',
  ])('a small change with an easy score is light: %s', (prompt) => {
    expect(chooseTier(prompt, undefined, easy)).toBe('light');
  });

  test('an easy score alone is not enough for the light model', () => {
    expect(chooseTier('arregla el login', undefined, easy)).toBe('mid');
  });

  test('words of a small change do not make a harder task light', () => {
    expect(chooseTier('rename the tenant model everywhere', undefined, ordinary)).toBe('mid');
    expect(chooseTier(`rename it. ${'And then more work. '.repeat(10)}`, undefined, easy)).toBe(
      'mid',
    );
  });

  test('a hard verdict is frontier whatever the words say', () => {
    expect(chooseTier('fix the typo', undefined, hard)).toBe('frontier');
  });

  test('a thread moves up and never down', () => {
    expect(chooseTier('fix the typo', 'frontier', easy)).toBe('frontier');
    expect(chooseTier('fix the typo', 'mid', easy)).toBe('mid');
    expect(chooseTier('arregla el login', 'light', ordinary)).toBe('mid');
  });
});

test.each([
  ['sí', true],
  ['ok, hazlo', true],
  ['continue', true],
  ['/compact', true],
  ['  ', true],
  ['no funciona cuando cierro el diálogo', false],
  ['sigue fallando el test', false],
  ['👍', false],
  ['fix login', false],
  ['okta login is broken', false],
  ['/review the whole auth module', false],
])('isContinuation(%p) is %p', (prompt, expected) => {
  expect(isContinuation(prompt)).toBe(expected);
});

test('every tier is a registry model that reads back as that tier, the top one the default', () => {
  for (const tier of ['light', 'mid', 'frontier'] as const) {
    expect(isModelForProvider('claude', modelOfTier(tier))).toBe(true);
    expect(tierOfModel(modelOfTier(tier))).toBe(tier);
  }
  expect(modelOfTier('frontier')).toBe(DEFAULT_MODEL);
  expect(tierOfModel('gpt-5.6-sol')).toBeUndefined();
});

describe('classifier input', () => {
  test('a long prompt keeps its first and last 63 tokens between the marks', () => {
    const ids = Array.from({ length: 300 }, (_, i) => i + 10);
    const window = classifierWindow(ids);
    expect(window).toHaveLength(128);
    expect([window[0], window[1], window[63], window[64], window[126], window[127]]).toEqual([
      2, 10, 72, 247, 309, 1,
    ]);
    expect(classifierWindow([7, 8])).toEqual([2, 7, 8, 1]);
  });

  test('calibration is linear between points and flat outside them', () => {
    const points = { x: [0.2, 0.4, 0.4, 0.8], y: [0, 0.1, 0.3, 0.9] };
    expect(calibrate(0.1, points)).toBe(0);
    expect(calibrate(0.3, points)).toBeCloseTo(0.05);
    expect(calibrate(0.6, points)).toBeCloseTo(0.6);
    expect(calibrate(0.95, points)).toBe(0.9);
  });
});
