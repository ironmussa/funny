import { describe, expect, test } from 'bun:test';

import committedInit from '../../plugin/index.cjs';
import { init as sourceInit } from '../plugin/index.js';
import { evflowDiagnostics } from './helpers/classic-language-service.js';

const UNKNOWN_CODE = 20001;
const WRONG_KIND_WARNING_CODE = 20002;
const SEQUENCE_CODE = 20004;

interface Case {
  method: string;
  prop: string;
  /** How the unknown-name message calls what is missing. */
  unknown: string;
  /** An element of the kind the property expects. */
  valid: string;
  /** An element of another kind, and the message it gets. */
  wrong: string;
  wrongMessage: string;
  severity: 'Error' | 'Warning';
  /** `string`: only one name; `array`: only a list; `either`: both. */
  accepts: 'string' | 'array' | 'either';
}

const COMMAND_FOR_EVENT = {
  valid: 'AnEvent',
  wrong: 'ACommand',
  wrongMessage: '"ACommand" is a command, expected an event',
};
const EVENT_FOR_COMMAND = {
  valid: 'ACommand',
  wrong: 'AnEvent',
  wrongMessage: '"AnEvent" is a event, expected a command',
};

function sliceCase(prop: string, valid: string, expected: string): Case {
  const wrong = valid === 'ACommand' ? 'AnEvent' : 'ACommand';
  const kind = valid === 'ACommand' ? 'event' : 'command';
  return {
    method: 'slice',
    prop,
    unknown: 'element',
    valid,
    wrong,
    wrongMessage: `"${wrong}" is a ${kind}, expected ${expected}`,
    severity: 'Warning',
    accepts: 'array',
  };
}

const CASES: Case[] = [
  {
    method: 'readModel',
    prop: 'from',
    unknown: 'event',
    ...COMMAND_FOR_EVENT,
    severity: 'Error',
    accepts: 'array',
  },
  {
    method: 'automation',
    prop: 'on',
    unknown: 'event',
    ...COMMAND_FOR_EVENT,
    severity: 'Error',
    accepts: 'string',
  },
  {
    method: 'automation',
    prop: 'triggers',
    unknown: 'command',
    ...EVENT_FOR_COMMAND,
    severity: 'Warning',
    accepts: 'either',
  },
  {
    method: 'aggregate',
    prop: 'handles',
    unknown: 'command',
    ...EVENT_FOR_COMMAND,
    severity: 'Error',
    accepts: 'array',
  },
  {
    method: 'aggregate',
    prop: 'emits',
    unknown: 'event',
    ...COMMAND_FOR_EVENT,
    severity: 'Error',
    accepts: 'array',
  },
  {
    method: 'screen',
    prop: 'displays',
    unknown: 'read model',
    valid: 'AReadModel',
    wrong: 'AnEvent',
    wrongMessage: '"AnEvent" is a event, expected a readModel',
    severity: 'Error',
    accepts: 'array',
  },
  {
    method: 'screen',
    prop: 'triggers',
    unknown: 'command',
    ...EVENT_FOR_COMMAND,
    severity: 'Warning',
    accepts: 'either',
  },
  {
    method: 'external',
    prop: 'receives',
    unknown: 'command',
    ...EVENT_FOR_COMMAND,
    severity: 'Warning',
    accepts: 'array',
  },
  {
    method: 'external',
    prop: 'emits',
    unknown: 'event',
    ...COMMAND_FOR_EVENT,
    severity: 'Warning',
    accepts: 'array',
  },
  {
    method: 'saga',
    prop: 'on',
    unknown: 'event',
    ...COMMAND_FOR_EVENT,
    severity: 'Error',
    accepts: 'array',
  },
  {
    method: 'saga',
    prop: 'triggers',
    unknown: 'command',
    ...EVENT_FOR_COMMAND,
    severity: 'Warning',
    accepts: 'either',
  },
  sliceCase('commands', 'ACommand', 'a command'),
  sliceCase('events', 'AnEvent', 'an event'),
  sliceCase('readModels', 'AReadModel', 'a readModel'),
  sliceCase('automations', 'AnAutomation', 'an automation'),
  sliceCase('aggregates', 'AnAggregate', 'an aggregate'),
  sliceCase('screens', 'AScreen', 'a screen'),
  sliceCase('externals', 'AnExternal', 'an external'),
  sliceCase('sagas', 'ASaga', 'a saga'),
];

// The committed plugin is what an editor loads: it must report what the source does.
describe.each([
  ['source', sourceInit],
  ['committed plugin', committedInit],
] as const)('evflow diagnostics (%s)', (_name, init) => {
  for (const { method, prop, accepts, ...expected } of CASES) {
    describe(`${method}.${prop}`, () => {
      const asString = (name: string) => `system.${method}('Subject', { ${prop}: '${name}' });`;
      const asArray = (...names: string[]) =>
        `system.${method}('Subject', { ${prop}: ${JSON.stringify(names)} });`;
      const one = accepts === 'string' ? asString : asArray;

      test('an unknown name is an error', () => {
        expect(evflowDiagnostics(init, one('Missing'))).toEqual([
          {
            message: `Unknown ${expected.unknown} "Missing"`,
            severity: 'Error',
            code: UNKNOWN_CODE,
            at: accepts === 'string' ? `'Missing'` : `"Missing"`,
          },
        ]);
      });

      test(`a name of another kind is reported as ${expected.severity}`, () => {
        expect(evflowDiagnostics(init, one(expected.wrong))).toEqual([
          {
            message: expected.wrongMessage,
            severity: expected.severity,
            code: expected.severity === 'Error' ? UNKNOWN_CODE : WRONG_KIND_WARNING_CODE,
            at: accepts === 'string' ? `'${expected.wrong}'` : `"${expected.wrong}"`,
          },
        ]);
      });

      test('a name of the expected kind is accepted', () => {
        expect(evflowDiagnostics(init, one(expected.valid))).toEqual([]);
      });

      test('reads the value only in the forms the property accepts', () => {
        const fromString = evflowDiagnostics(init, asString('Missing'));
        const fromArray = evflowDiagnostics(init, asArray('Missing', 'Missing'));
        expect(fromString).toHaveLength(accepts === 'array' ? 0 : 1);
        expect(fromArray).toHaveLength(accepts === 'string' ? 0 : 2);
      });
    });
  }

  test('sequence reports each step that is not an element', () => {
    expect(
      evflowDiagnostics(init, `system.sequence('Flow', 'ACommand -> Missing -> AnEvent');`),
    ).toEqual([
      {
        message: 'Unknown element "Missing" in sequence',
        severity: 'Error',
        code: SEQUENCE_CODE,
        at: 'Missing',
      },
    ]);
  });
});
