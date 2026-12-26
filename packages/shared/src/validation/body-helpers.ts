import { z, type ZodTypeAny } from 'zod';

/** A required, non-empty string field; `message` answers a missing, empty or non-text value. */
export const requiredText = (message: string) => z.string({ error: message }).min(1, message);

/**
 * An optional field of a JSON body. `null` reads as absent: routes always took
 * it so, and some callers send it for a value they do not have.
 */
export const optionalField = <TSchema extends ZodTypeAny>(schema: TSchema) =>
  schema.nullish().transform((value) => value ?? undefined);
