import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_AUTO_MODEL_LEVELS,
  resolveAutoModelLevels,
} from '@funny/shared/contracts/auto-model';
import { isContinuation } from '@funny/shared/contracts/auto-model-judge';
import { DEFAULT_MODEL } from '@funny/shared/models';

import { calibrate, classifierWindow } from '../../../services/model-router/classifier-input.js';
import {
  isStuck,
  judgedLevel,
  levelOfModel,
  modelOfLevel,
  notBelow,
} from '../../../services/model-router/policy.js';

const easy = { tier: 'efficient', difficulty: 0.01 } as const;
const ordinary = { tier: 'efficient', difficulty: 0.2 } as const;
const hard = { tier: 'capable', difficulty: 0.9 } as const;

describe('judgedLevel', () => {
  test.each([
    'corrige el typo en el README',
    'cambia el color del botón a azul',
    'rename getUser to fetchUser',
    'bump the version to 1.2.3',
    'haz commit',
    'corre los tests',
    'añade un comentario a esta función',
    'quita el import sin usar de app.ts',
    'cambia el padding de la tarjeta a 12px',
    'add dist/ to .gitignore',
  ])('a small change with an easy score is light: %s', (prompt) => {
    expect(judgedLevel(prompt, easy)).toBe('light');
  });

  test('an easy score alone is not enough for the light model', () => {
    expect(judgedLevel('arregla el login', easy)).toBe('mid');
  });

  test.each([
    'two workers sometimes process the same job twice, fix it',
    'encuentra la condición de carrera entre el webhook y el cron',
    'la memoria crece hasta que el servidor muere',
    'the report is off by a few cents and nobody can say why',
    'el pago falla a veces y no hay patrón',
    'split the billing table with zero downtime',
    'pasa los ids a uuid sin ventana de mantenimiento',
    'rediseña el esquema de facturas',
  ])('a hard problem is frontier although it scores easy: %s', (prompt) => {
    expect(judgedLevel(prompt, easy)).toBe('frontier');
  });

  test.each([
    'añade una tarjeta con la memoria usada',
    'show a message when the email is a duplicate',
    'rediseña el botón de guardar',
    'write the guide to deploy to production',
  ])('a technical word alone does not make ordinary work hard: %s', (prompt) => {
    expect(judgedLevel(prompt, easy)).toBe('mid');
  });

  test('a small change that names a hard problem is still small', () => {
    expect(judgedLevel('fix the typo in "race condition"', easy)).toBe('light');
  });

  test('words of a small change do not make a harder task light', () => {
    expect(judgedLevel('rename the tenant model everywhere', ordinary)).toBe('mid');
    expect(judgedLevel(`rename it. ${'And then more work. '.repeat(10)}`, easy)).toBe('mid');
  });

  test('a hard verdict is frontier whatever the words say', () => {
    expect(judgedLevel('fix the typo', hard)).toBe('frontier');
  });
});

test('a thread moves up and never down', () => {
  expect(notBelow('frontier', 'light')).toBe('frontier');
  expect(notBelow('mid', 'light')).toBe('mid');
  expect(notBelow('light', 'mid')).toBe('mid');
  expect(notBelow(undefined, 'light')).toBe('light');
});

test('an agent is stuck when most of its last calls failed, not when one did', () => {
  const calls = (outputs: string) =>
    [...outputs].map((each) => ({ output: each === 'x' ? 'Exit code 1\nfail' : 'done' }));
  expect(isStuck(calls('..xx.x'))).toBe(true);
  expect(isStuck(calls('x...x'))).toBe(false);
  // It failed at first and then went on.
  expect(isStuck(calls('xxxx.....'))).toBe(false);
  expect(isStuck([])).toBe(false);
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

describe('modelOfLevel', () => {
  const codex = { provider: 'codex', model: 'gpt-5.6-sol' };
  const pi = { provider: 'pi', model: 'default' };
  const levels = resolveAutoModelLevels({ light: pi, mid: codex });
  const runnable = (providers: string[], current = 'claude', unavailableModels: string[] = []) => ({
    providers,
    current,
    unavailableModels,
  });

  test('a level runs on the model the user set, of any provider', () => {
    const all = runnable(['claude', 'codex', 'pi']);
    expect(modelOfLevel('light', levels, all)).toEqual(pi);
    expect(modelOfLevel('mid', levels, all)).toEqual(codex);
    expect(modelOfLevel('frontier', levels, all)).toEqual({
      provider: 'claude',
      model: DEFAULT_MODEL,
    });
  });

  test('a level the runner cannot start goes up first, then down', () => {
    expect(modelOfLevel('light', levels, runnable(['claude', 'codex']))).toEqual(codex);
    expect(modelOfLevel('light', levels, runnable(['claude']))).toEqual(levels.frontier);
    expect(modelOfLevel('frontier', levels, runnable(['codex', 'pi']))).toEqual(codex);
    expect(
      modelOfLevel('frontier', levels, runnable(['claude', 'pi'], 'claude', [DEFAULT_MODEL])),
    ).toEqual(pi);
  });

  test('with no level that can run, the default model of a provider that can', () => {
    const choice = modelOfLevel(
      'mid',
      DEFAULT_AUTO_MODEL_LEVELS,
      runnable(['pi', 'codex'], 'codex'),
    );
    expect(choice?.provider).toBe('codex');
    expect(
      modelOfLevel('mid', DEFAULT_AUTO_MODEL_LEVELS, runnable(['pi'], 'codex'))?.provider,
    ).toBe('pi');
  });

  test('an old Claude Code gets a model it has, and nothing when nobody can run it', () => {
    const tooNew = ['haiku-5.5', 'sonnet-5.6', DEFAULT_MODEL, 'opus-5'];
    const old = runnable(['claude'], 'claude', tooNew);
    expect(modelOfLevel('mid', DEFAULT_AUTO_MODEL_LEVELS, old)).toEqual({
      provider: 'claude',
      model: 'opus',
    });
    expect(modelOfLevel('mid', levels, runnable([], 'codex'))).toBeNull();
  });
});

test('a model picked by hand has the level it is set for, else its Claude family’s', () => {
  const levels = resolveAutoModelLevels({
    light: { provider: 'codex', model: 'gpt-5.6-luna' },
    mid: { provider: 'claude', model: 'opus-5.6' },
  });
  const claude = (model: string) => levelOfModel({ provider: 'claude', model }, levels);
  expect(levelOfModel({ provider: 'codex', model: 'gpt-5.6-luna' }, levels)).toBe('light');
  expect(claude('haiku-5.5')).toBe('light');
  expect(claude('sonnet-5.6')).toBe('mid');
  expect(claude('opus-5')).toBe('frontier');
  expect(levelOfModel({ provider: 'codex', model: 'gpt-5.6-sol' }, levels)).toBeUndefined();
});

test('two providers with a model of the same name are two levels', () => {
  const levels = resolveAutoModelLevels({
    light: { provider: 'pi', model: 'default' },
    frontier: { provider: 'cursor', model: 'default' },
  });
  expect(levelOfModel({ provider: 'pi', model: 'default' }, levels)).toBe('light');
  expect(levelOfModel({ provider: 'cursor', model: 'default' }, levels)).toBe('frontier');
  expect(levelOfModel({ provider: 'opencode', model: 'default' }, levels)).toBeUndefined();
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
