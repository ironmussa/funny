/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The inputs a run starts with: the workflow's defaults, what its owner gave,
 * and the ones every workflow gets. Checked before a run is stored.
 */
import type { JsonObject, JsonValue } from '@funny/shared/json';
import type { ParsedInputDef, ParsedWorkflow } from '@funny/workflows';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

const MATCHES: Record<ParsedInputDef['type'], z.ZodType> = {
  string: z.string(),
  number: z.number(),
  boolean: z.boolean(),
  array: z.array(z.json()),
  object: z.record(z.string(), z.json()),
};

const isMissing = (value: JsonValue | undefined) =>
  value === undefined || value === null || value === '';

/** The inputs of a run, or everything that is wrong with the ones given. */
export function runInputs(
  workflow: Pick<ParsedWorkflow, 'inputs'>,
  given: JsonObject,
  /** What every workflow gets, whatever it declares. */
  system: JsonObject & { prompt: string; threadId: string },
): Result<JsonObject, string> {
  const declared = workflow.inputs ?? {};
  const unknown = Object.keys(given).filter(
    (name) => !Object.hasOwn(declared, name) && !Object.hasOwn(system, name),
  );
  const inputs: JsonObject = {};
  for (const [name, { default: value }] of Object.entries(declared)) {
    if (value !== undefined) inputs[name] = value;
  }
  Object.assign(inputs, given, system);
  const problems = Object.entries(declared).flatMap(([name, { required, type }]) => {
    const value = inputs[name];
    if (isMissing(value)) {
      if (required) return [`input "${name}" is required`];
      if (value === undefined) return [];
    }
    return MATCHES[type].safeParse(value).success ? [] : [`input "${name}" must be ${type}`];
  });
  problems.unshift(...unknown.map((name) => `unknown input "${name}"`));
  return problems.length > 0 ? err(problems.join('; ')) : ok(inputs);
}
