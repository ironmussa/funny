import { validationErr, type DomainError } from '@funny/shared/errors';
import type { Context } from 'hono';
import { err, ok, type Result } from 'neverthrow';
import { z, type ZodTypeAny } from 'zod';

/** Parse and validate a Hono JSON request body at the route boundary. */
export async function parseJsonBody<TSchema extends ZodTypeAny>(
  c: Context,
  schema: TSchema,
): Promise<Result<z.infer<TSchema>, DomainError>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return err(validationErr('Invalid JSON request body'));
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return err(validationErr(firstIssue?.message ?? 'Invalid request body'));
  }
  return ok(parsed.data);
}

/** Parse and validate Hono query parameters at the route boundary. */
export function parseQuery<TSchema extends ZodTypeAny>(
  c: Context,
  schema: TSchema,
): Result<z.infer<TSchema>, DomainError> {
  const parsed = schema.safeParse(queryValues(c));
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return err(validationErr(firstIssue?.message ?? 'Invalid query parameters'));
  }
  return ok(parsed.data);
}

export { queryBoolean, queryList } from '@funny/shared/validation/query-helpers';

interface QueryValues {
  [param: string]: string | string[];
}

function queryValues(c: Context): QueryValues {
  const values: QueryValues = {};
  for (const [key, allValues] of Object.entries(c.req.queries())) {
    if (!allValues) continue;
    if (allValues.length > 1) values[key] = allValues;
    else if (allValues[0] !== undefined) values[key] = allValues[0];
  }
  return values;
}
