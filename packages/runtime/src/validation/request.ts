import { badRequest, validationErr, type DomainError } from '@funny/shared/errors';
import type { JsonValue } from '@funny/shared/json';
import type { Context } from 'hono';
import { err, ok, type Result } from 'neverthrow';
import { z, type ZodTypeAny } from 'zod';

import type { HonoEnv } from '../types/hono-env.js';
import { validate } from './schemas.js';

/** Parse and validate a Hono JSON request body at the route boundary. */
export async function parseJsonBody<TSchema extends ZodTypeAny>(
  c: Context,
  schema: TSchema,
): Promise<Result<z.infer<TSchema>, DomainError>> {
  let body: unknown;
  try {
    body = await c.req.json<JsonValue>();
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

/** The request's JSON body validated against `schema`; a missing or malformed body reads as `{}`. */
export async function readBody<Body>(
  c: Context<HonoEnv>,
  schema: z.ZodType<Body> | undefined,
): Promise<Result<Body, DomainError>> {
  if (!schema) {
    // SAFETY: a route without a body schema declares Body = undefined (the default).
    return ok(undefined as Body);
  }
  return validate(schema, await c.req.json<JsonValue>().catch(() => ({})));
}

/** The required `?path=` query parameter. */
export function requirePathQuery(c: Context): Result<string, DomainError> {
  const path = c.req.query('path');
  return path ? ok(path) : err(badRequest('Missing required query parameter: path'));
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
  [name: string]: string | string[];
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
