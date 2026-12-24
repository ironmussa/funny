/**
 * What the files of the default branch change in the rows funny keeps of them
 * (openspec repo-automations, D8 and D13). Pure: the reader says what each
 * file is, and the writer stores the answer.
 *
 * A file belongs to the row with its `id`, so a renamed file keeps its
 * automation. One that cannot be read far enough to say its `id` belongs to
 * the row that was at its path.
 *
 * @domain subdomain: Automation
 * @domain type: domain-service
 * @domain layer: domain
 */

import type { InvalidFile, RepoDefinition } from './definition.js';

/** What funny keeps of a definition, as far as the plan needs it. */
export interface KnownDefinition {
  rowId: string;
  definitionId: string | null;
  path: string;
  version: string | null;
  error: string | null;
  removed: boolean;
}

/** What a file of the folder is now. */
export type ReadFile = { path: string } & (
  | { state: 'unchanged'; id: string }
  | { state: 'valid'; definition: RepoDefinition; sources: string; version: string }
  | { state: 'invalid'; error: InvalidFile }
);

export interface DefinitionWrite {
  /** Null: a file without an `id` that can be read. Its row only shows the error. */
  definitionId: string | null;
  path: string;
  error: string | null;
  /** Absent: the last valid definition stays in force. */
  valid?: { definition: RepoDefinition; sources: string; version: string };
}

export interface DefinitionsPlan {
  writes: DefinitionWrite[];
  /** Rows whose file is gone. */
  removed: string[];
  /** Rows of files that had no `id` and now have one, or are gone. */
  dropped: string[];
}

function idOf(file: ReadFile, atPath: ReadonlyMap<string, KnownDefinition>): string | null {
  if (file.state === 'unchanged') return file.id;
  if (file.state === 'valid') return file.definition.id;
  return file.error.id ?? atPath.get(file.path)?.definitionId ?? null;
}

function writeOf(file: ReadFile, definitionId: string | null): DefinitionWrite {
  const base = { definitionId, path: file.path };
  if (file.state === 'invalid') return { ...base, error: file.error.message };
  if (file.state === 'unchanged') return { ...base, error: null };
  const { definition, sources, version } = file;
  return { ...base, error: null, valid: { definition, sources, version } };
}

/** Several files with one `id`: none of them is taken, and each says why. */
function repeated(id: string, files: ReadFile[], known: KnownDefinition | undefined) {
  const error = `the id "${id}" is in more than one file: ${files.map((file) => file.path).join(', ')}`;
  const holder = files.find((file) => file.path === known?.path) ?? files[0];
  return files.map(({ path }): DefinitionWrite => ({
    definitionId: path === holder?.path ? id : null,
    path,
    error,
  }));
}

/** Whether a row already says what `write` would. */
const holds = (row: KnownDefinition | undefined, write: DefinitionWrite): boolean =>
  row !== undefined &&
  !row.removed &&
  row.path === write.path &&
  row.error === write.error &&
  (!write.valid || row.version === write.valid.version);

export function planDefinitions(
  known: readonly KnownDefinition[],
  files: readonly ReadFile[],
): DefinitionsPlan {
  const live = known.filter((row) => !row.removed);
  const atPath = new Map(live.map((row) => [row.path, row]));
  const byId = new Map(known.flatMap((row) => (row.definitionId ? [[row.definitionId, row]] : [])));
  const nameless = new Map(
    known.flatMap((row) => (row.definitionId === null ? [[row.path, row]] : [])),
  );

  const groups = new Map<string, ReadFile[]>();
  const writes: DefinitionWrite[] = [];
  for (const file of files) {
    const id = idOf(file, atPath);
    if (id === null) writes.push(writeOf(file, null));
    else groups.set(id, [...(groups.get(id) ?? []), file]);
  }
  for (const [id, group] of groups) {
    const [only] = group;
    if (group.length > 1) writes.push(...repeated(id, group, byId.get(id)));
    else if (only) writes.push(writeOf(only, id));
  }

  const kept = new Set(
    writes.flatMap((write) => (write.definitionId === null ? [write.path] : [])),
  );
  return {
    writes: writes.filter(
      (write) =>
        !holds(
          write.definitionId === null ? nameless.get(write.path) : byId.get(write.definitionId),
          write,
        ),
    ),
    removed: live.flatMap((row) =>
      row.definitionId !== null && !groups.has(row.definitionId) ? [row.rowId] : [],
    ),
    dropped: [...nameless.values()].flatMap((row) => (kept.has(row.path) ? [] : [row.rowId])),
  };
}
