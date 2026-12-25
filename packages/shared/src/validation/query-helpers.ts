import { z, type ZodTypeAny } from 'zod';

import { isString } from '../lib/value-guards.js';

/** Boolean query coercion that treats "false" as false, unlike z.coerce.boolean(). */
export const queryBoolean = z.preprocess((value) => {
  if (!isString(value)) return value;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return value;
}, z.boolean());

/** Query list coercion supporting repeated params and comma-separated values. */
export function queryList<TSchema extends ZodTypeAny>(itemSchema: TSchema) {
  return z.preprocess((value) => {
    const values = Array.isArray(value) ? value : isString(value) ? [value] : value;
    if (!Array.isArray(values)) return values;
    return values
      .flatMap((item: string) => item.split(',').map((part: string) => part.trim()))
      .filter(Boolean);
  }, z.array(itemSchema));
}
