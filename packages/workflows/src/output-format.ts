/**
 * `output_format`: the shape an agent step's answer must have.
 *
 * A small, declared subset of JSON Schema. What is outside of it is refused
 * when the workflow is parsed, so a rule an author wrote is never ignored.
 */

import { isJsonObject, type JsonObject, type JsonValue } from '@funny/shared/json';
import { z } from 'zod';

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** The schema of one value of an answer. */
interface OutputValueFormat {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  /** For the agent to read; nothing checks it. */
  description?: string;
  enum?: Array<string | number | boolean | null>;
  properties?: Record<string, OutputValueFormat>;
  required?: string[];
  items?: OutputValueFormat;
}

const valueFormat: z.ZodType<OutputValueFormat> = z.lazy(() =>
  z
    .object({
      type: z
        .enum(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
        .optional(),
      description: z.string().optional(),
      enum: z.array(scalar).min(1).optional(),
      properties: z.record(z.string(), valueFormat).optional(),
      required: z.array(z.string()).optional(),
      items: valueFormat.optional(),
    })
    .strict(),
);

export const outputFormatSchema = z
  .object({
    type: z.literal('object'),
    description: z.string().optional(),
    properties: z.record(z.string(), valueFormat),
    required: z.array(z.string()).optional(),
  })
  .strict();

export type OutputFormat = z.infer<typeof outputFormatSchema>;

export type OutputCheck = { ok: true; json: JsonObject } | { ok: false; problem: string };

/** The most problems one answer is told about at once. */
const MAX_PROBLEMS = 5;

/**
 * The answer in an agent's `text`, checked against `format`: its last JSON
 * block, or the JSON object it ends with.
 */
export function checkOutput(format: OutputFormat, text: string): OutputCheck {
  const json = lastJsonObject(text);
  if (!json) return { ok: false, problem: 'the answer holds no JSON object' };
  const problems = valueProblems(format, json, '');
  if (problems.length === 0) return { ok: true, json };
  return { ok: false, problem: problems.slice(0, MAX_PROBLEMS).join('; ') };
}

/** What an agent is told, after its prompt, about the answer the step needs. */
export function outputInstructions(format: OutputFormat): string {
  return [
    'End your answer with one ```json block that matches this JSON Schema:',
    '```json',
    JSON.stringify(format, null, 2),
    '```',
  ].join('\n');
}

/** What an agent is told when its answer does not match. */
export function outputCorrection(problem: string): string {
  return `Your answer cannot be used: ${problem}. Answer again with only the corrected \`\`\`json block.`;
}

function lastJsonObject(text: string): JsonObject | undefined {
  const fenced = [...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi)].at(-1)?.[1];
  return (fenced && parseObject(fenced)) || parseObject(text) || trailingObject(text);
}

/** The outermost object that ends at the text's last brace, with prose around it. */
function trailingObject(text: string): JsonObject | undefined {
  const end = text.lastIndexOf('}') + 1;
  for (let at = text.indexOf('{'); at >= 0 && at < end; at = text.indexOf('{', at + 1)) {
    const found = parseObject(text.slice(at, end));
    if (found) return found;
  }
  return undefined;
}

function parseObject(source: string): JsonObject | undefined {
  try {
    const value: JsonValue = JSON.parse(source);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

type JsonType = Exclude<NonNullable<OutputValueFormat['type']>, 'integer'>;

function typeOf(value: JsonValue): JsonType {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (isJsonObject(value)) return 'object';
  if (value === true || value === false) return 'boolean';
  return Number.isFinite(value) ? 'number' : 'string';
}

function matchesType(type: OutputValueFormat['type'], value: JsonValue): boolean {
  if (type === undefined) return true;
  if (type === 'integer') return Number.isInteger(value);
  return typeOf(value) === type;
}

function valueProblems(format: OutputValueFormat, value: JsonValue, path: string): string[] {
  const where = path ? `"${path}"` : 'the answer';
  if (!matchesType(format.type, value)) {
    return [`${where} must be of type ${format.type}, not ${typeOf(value)}`];
  }
  if (format.enum && !format.enum.some((allowed) => allowed === value)) {
    return [`${where} must be one of ${format.enum.map((v) => JSON.stringify(v)).join(', ')}`];
  }
  if (Array.isArray(value)) {
    const { items } = format;
    return items ? value.flatMap((item, i) => valueProblems(items, item, `${path}[${i}]`)) : [];
  }
  return isJsonObject(value) ? fieldProblems(format, value, path) : [];
}

function fieldProblems(format: OutputValueFormat, value: JsonObject, path: string): string[] {
  const at = (field: string) => (path ? `${path}.${field}` : field);
  const missing = (format.required ?? [])
    .filter((field) => !Object.hasOwn(value, field))
    .map((field) => `"${at(field)}" is missing`);
  const wrong = Object.entries(format.properties ?? {}).flatMap(([field, fieldFormat]) => {
    const own = Object.hasOwn(value, field) ? value[field] : undefined;
    return own === undefined ? [] : valueProblems(fieldFormat, own, at(field));
  });
  return [...missing, ...wrong];
}
