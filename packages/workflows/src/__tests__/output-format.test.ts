import { describe, expect, test } from 'bun:test';

import {
  checkOutput,
  outputFormatSchema,
  outputInstructions,
  type OutputFormat,
} from '../output-format.js';
import { parseWorkflowYaml } from '../parse.js';

const review: OutputFormat = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    score: { type: 'integer' },
    findings: {
      type: 'array',
      items: { type: 'object', properties: { line: { type: 'number' } }, required: ['line'] },
    },
  },
  required: ['verdict'],
};

describe('checkOutput finds the answer', () => {
  const pass = { verdict: 'pass' };
  test.each([
    ['a fenced block', 'Done.\n```json\n{"verdict":"pass"}\n```\n', pass],
    ['a fence without a language', '```\n{"verdict":"pass"}\n```', pass],
    [
      'the last of two blocks',
      '```json\n{"verdict":"fail"}\n```\n```json\n{"verdict":"pass"}\n```',
      pass,
    ],
    ['plain JSON', ' {"verdict":"pass"} ', pass],
    ['JSON with prose around it', 'I use {braces}. So: {"verdict":"pass"} as asked.', pass],
    [
      'a string that holds a fence',
      '```json\n{"verdict":"pass","note":"run\\n```sh```"}\n```',
      { verdict: 'pass', note: 'run\n```sh```' },
    ],
    [
      'fields the format does not name',
      '{"verdict":"pass","more":1}',
      { verdict: 'pass', more: 1 },
    ],
  ])('%s', (_name, text, json) => {
    expect(checkOutput(review, text)).toEqual({ ok: true, json });
  });
});

describe('checkOutput says what is wrong', () => {
  test.each([
    ['', 'the answer holds no JSON object'],
    ['No problems found.', 'the answer holds no JSON object'],
    ['["pass"]', 'the answer holds no JSON object'],
    ['{"score":1}', '"verdict" is missing'],
    ['{"verdict":true}', '"verdict" must be of type string, not boolean'],
    ['{"verdict":null}', '"verdict" must be of type string, not null'],
    ['{"verdict":"maybe"}', '"verdict" must be one of "pass", "fail"'],
    ['{"verdict":"pass","score":1.5}', '"score" must be of type integer, not number'],
    ['{"verdict":"pass","findings":{}}', '"findings" must be of type array, not object'],
    ['{"verdict":"pass","findings":[{"line":1},{}]}', '"findings[1].line" is missing'],
    [
      '{"findings":[{"line":"3"}]}',
      '"verdict" is missing; "findings[0].line" must be of type number, not string',
    ],
  ])('%s', (text, problem) => {
    expect(checkOutput(review, text)).toEqual({ ok: false, problem });
  });

  test('a required field named like an Object method is not taken as present', () => {
    const format: OutputFormat = { type: 'object', properties: {}, required: ['toString'] };
    expect(checkOutput(format, '{}')).toMatchObject({ ok: false });
  });
});

test('the instructions carry the whole format', () => {
  expect(outputInstructions(review)).toContain(JSON.stringify(review, null, 2));
});

describe('an unsupported feature is refused, not ignored', () => {
  test.each([
    ['additionalProperties', { type: 'object', properties: {}, additionalProperties: false }],
    ['pattern', { type: 'object', properties: { a: { type: 'string', pattern: 'x' } } }],
    ['a list of types', { type: 'object', properties: { a: { type: ['string', 'null'] } } }],
    [
      'minItems inside items',
      {
        type: 'object',
        properties: { a: { type: 'array', items: { type: 'array', minItems: 1 } } },
      },
    ],
  ])('%s', (_name, format) => {
    expect(outputFormatSchema.safeParse(format).success).toBe(false);
  });

  test('the workflow names the step', () => {
    const parsed = parseWorkflowYaml(`
name: w
nodes:
  - id: a
    spawn_agent:
      prompt: p
      output_format:
        type: object
        properties:
          x: { type: string, pattern: '^a' }
`);
    expect(parsed).toMatchObject({
      ok: false,
      error: {
        issues: [
          {
            path: 'nodes.0.spawn_agent.output_format.properties.x',
            message: expect.stringContaining('pattern'),
          },
        ],
      },
    });
  });
});
