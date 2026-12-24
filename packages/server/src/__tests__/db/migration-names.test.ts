/**
 * A migration's name is how a database knows it was applied. The ones up to 201
 * are numbered in sequence, so two branches took the same number more than once;
 * the ones after them are named by the UTC minute they were written.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(join(import.meta.dir, '../../db/migrate.ts'), 'utf8');
const names = Array.from(source.matchAll(/^ {4}name: '([^']+)',$/gm), (match) => match[1]);

/** The last migration named by a number. */
const LAST_NUMBERED = '201_sandbox_capacity';

/** `YYYYMMDDHHMM_what_it_does`, with a date that exists. */
function isDated(name: string): boolean {
  const parts = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)_[a-z0-9_]+$/.exec(name);
  if (!parts) return false;
  const [, year, month, day, hour, minute] = parts;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:00.000Z`;
  const date = new Date(iso);
  return !Number.isNaN(date.getTime()) && date.toISOString() === iso;
}

describe('migration names', () => {
  test('are unique', () => {
    expect(names.length).toBeGreaterThan(200);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  test('a new one is named by its date: YYYYMMDDHHMM_what_it_does (date -u +%Y%m%d%H%M)', () => {
    const last = names.indexOf(LAST_NUMBERED);
    expect(last).toBeGreaterThan(0);
    expect(names.slice(last + 1).filter((name) => !isDated(name))).toEqual([]);
  });

  test('a number, or a date that does not exist, is refused', () => {
    expect(isDated('202612242110_message_search_index')).toBe(true);
    expect(isDated('202_message_search_index')).toBe(false);
    expect(isDated('202613241510_message_search_index')).toBe(false);
  });
});
