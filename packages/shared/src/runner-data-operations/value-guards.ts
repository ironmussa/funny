/**
 * Type guards for values the data operation mappers read before they have a
 * declared type. Each guard is one `typeof` check, so a call site branches on
 * a named, typed result.
 */

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

export function isBigInt(value: unknown): value is bigint {
  return typeof value === 'bigint';
}

/** Any non-null object, arrays included. */
export function isObject<T>(value: T): value is T & object {
  return typeof value === 'object' && value !== null;
}
