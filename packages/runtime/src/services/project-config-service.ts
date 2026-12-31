/**
 * @domain subdomain: Project Management
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 * @domain depends: Filesystem
 *
 * Manages `.funny.json` project configuration (envFiles, portGroups, postCreate).
 * Merges updates with existing file content to preserve unknown fields.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FunnyProjectConfig } from '@funny/shared';
import { conflict, internal, type DomainError } from '@funny/shared/errors';
import { checkFunnyProjectConfig } from '@funny/shared/funny-config-schema';
import { parseStoredJson } from '@funny/shared/json-validation';
import { err, ok, Result } from 'neverthrow';
import { z } from 'zod';

const CONFIG_FILENAME = '.funny.json';
const fileSchema = z.record(z.string(), z.json());

/** Read `.funny.json` from a project directory; `{}` when it is missing or invalid. */
export function getConfig(projectPath: string): FunnyProjectConfig {
  const filePath = join(projectPath, CONFIG_FILENAME);
  if (!existsSync(filePath)) return {};
  return checkFunnyProjectConfig(readFileSync(filePath, 'utf-8')).config ?? {};
}

/**
 * Update `.funny.json`, merged with the file's content as written, so what the
 * form does not show is kept: unknown fields, and an entry funny ignores. A file funny cannot read is refused (409, with its errors), never
 * replaced: merging into `{}` would erase everything the form does not show.
 */
export function updateConfig(
  projectPath: string,
  config: FunnyProjectConfig,
): Result<void, DomainError> {
  const filePath = join(projectPath, CONFIG_FILENAME);

  let existing: z.infer<typeof fileSchema> = {};
  if (existsSync(filePath)) {
    const raw = readFileSync(filePath, 'utf-8');
    const check = checkFunnyProjectConfig(raw);
    if (!check.config) {
      return err(
        conflict(
          `.funny.json has errors, so it was not changed: ${check.errors.join('; ')}. Fix the file first.`,
        ),
      );
    }
    const file = parseStoredJson(fileSchema, raw, CONFIG_FILENAME);
    if (file.ok) existing = file.value;
  }

  // Merge known fields
  const { envFiles, portGroups, postCreate } = config;
  const updated = {
    ...existing,
    ...(envFiles !== undefined && { envFiles }),
    ...(portGroups !== undefined && { portGroups }),
    ...(postCreate !== undefined && { postCreate }),
  };

  return Result.fromThrowable(
    () => writeFileSync(filePath, JSON.stringify(updated, null, 2) + '\n', 'utf-8'),
    (e) => internal(`Cannot write .funny.json: ${e instanceof Error ? e.message : String(e)}`),
  )().andThen(() => ok(undefined));
}
