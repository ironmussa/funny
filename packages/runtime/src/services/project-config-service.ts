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
import { err, ok, Result } from 'neverthrow';

const CONFIG_FILENAME = '.funny.json';

/** Read `.funny.json` from a project directory; `{}` when it is missing or invalid. */
export function getConfig(projectPath: string): FunnyProjectConfig {
  const filePath = join(projectPath, CONFIG_FILENAME);
  if (!existsSync(filePath)) return {};
  return checkFunnyProjectConfig(readFileSync(filePath, 'utf-8')).config ?? {};
}

/**
 * Update `.funny.json`, merged with the file's content so unknown fields are
 * kept. A file funny cannot read is refused (409, with its errors), never
 * replaced: merging into `{}` would erase everything the form does not show.
 */
export function updateConfig(
  projectPath: string,
  config: FunnyProjectConfig,
): Result<void, DomainError> {
  const filePath = join(projectPath, CONFIG_FILENAME);

  let existing: FunnyProjectConfig = {};
  if (existsSync(filePath)) {
    const check = checkFunnyProjectConfig(readFileSync(filePath, 'utf-8'));
    if (!check.config) {
      return err(
        conflict(
          `.funny.json has errors, so it was not changed: ${check.errors.join('; ')}. Fix the file first.`,
        ),
      );
    }
    existing = check.config;
  }

  // Merge known fields
  if (config.envFiles !== undefined) existing.envFiles = config.envFiles;
  if (config.portGroups !== undefined) existing.portGroups = config.portGroups;
  if (config.postCreate !== undefined) existing.postCreate = config.postCreate;

  return Result.fromThrowable(
    () => writeFileSync(filePath, JSON.stringify(existing, null, 2) + '\n', 'utf-8'),
    (e) => internal(`Cannot write .funny.json: ${e instanceof Error ? e.message : String(e)}`),
  )().andThen(() => ok(undefined));
}
