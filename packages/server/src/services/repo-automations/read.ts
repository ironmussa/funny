/**
 * Reads `.funny/automations/` at one commit (openspec repo-automations, D8 and
 * D13). What did not change since it was last read is recognized by git's ids
 * and not read again.
 *
 * @domain subdomain: Automation
 * @domain type: domain-service
 * @domain layer: application
 */

import { REPO_AUTOMATIONS_DIR, type RepoAutomationFile } from '@funny/shared/contracts/automations';
import { MAX_ROLE_INPUT_LENGTH } from '@funny/shared/role-inputs';
import { errAsync, ok, okAsync, ResultAsync, safeTry } from 'neverthrow';

import type {
  CodeHost,
  FactoryRepoReader,
  HostCallError,
  RepoEntry,
} from '../factory/host/index.js';
import {
  type DefinitionSources,
  type InvalidFile,
  MAX_SKILL_FILES,
  parseRepoFile,
  SKILL_MAIN,
  skillOf,
  type StoredSkill,
  versionOf,
} from './definition.js';
import type { ReadFile } from './plan.js';

const MAX_DEFINITIONS = 50;
export const MAX_DEFINITION_BYTES = 32 * 1024;

export type DefinitionHost = Pick<CodeHost, 'listFolderAt' | 'readFileAt'>;

/** A valid definition as it was read last, by the path of its file. */
export type LastRead = ReadonlyMap<string, { id: string; sources: DefinitionSources }>;

/** The host failed (try again), or the file is not valid (say so). */
type ReadError = { host: HostCallError } | { invalid: InvalidFile };

const invalid = (message: string, id?: string): ReadError => ({ invalid: { id, message } });

/** The repository at one commit; each folder is listed once. */
function snapshot(host: DefinitionHost, reader: FactoryRepoReader, sha: string) {
  const folders = new Map<string, ResultAsync<RepoEntry[] | null, HostCallError>>();
  const folder = (path: string) => {
    const listed = folders.get(path) ?? host.listFolderAt(reader, path, sha);
    folders.set(path, listed);
    return listed;
  };
  return {
    folder,
    /** The entry at `path`, from the listing of the folder it is in. */
    entry(path: string): ResultAsync<RepoEntry | null, HostCallError> {
      const cut = path.lastIndexOf('/');
      return folder(cut < 0 ? '' : path.slice(0, cut)).map(
        (entries) => entries?.find(({ name }) => name === path.slice(cut + 1)) ?? null,
      );
    },
    text: (path: string) => host.readFileAt(reader, path, sha),
  };
}

type Snapshot = ReturnType<typeof snapshot>;

const hostFailed = (host: HostCallError): ReadError => ({ host });

/** The text of a tracked file, refused by name when it is not one or is too long. */
function fileText(at: Snapshot, path: string, entry: RepoEntry | null, limit: number) {
  if (!entry) return errAsync(invalid(`${path} is not in the repository`));
  if (entry.type !== 'file') return errAsync(invalid(`${path} is not a file`));
  if (entry.size > limit) return errAsync(invalid(`${path} is longer than ${limit} bytes`));
  return at
    .text(path)
    .mapErr(hostFailed)
    .andThen((text) =>
      text?.trim() ? okAsync(text) : errAsync(invalid(`${path} is empty or cannot be read`)),
    );
}

const isMarkdown = ({ name }: RepoEntry) => name.toLowerCase().endsWith('.md');

/** A skill's Markdown: `SKILL.md` and the files beside it. */
function readSkill(at: Snapshot, path: string): ResultAsync<StoredSkill, ReadError> {
  return safeTry(async function* () {
    const entries = (yield* at.folder(path).mapErr(hostFailed)) ?? [];
    const files = entries.filter((entry) => isMarkdown(entry));
    if (!files.some(({ name }) => name === SKILL_MAIN)) {
      return errAsync(invalid(`the skill ${path} has no ${SKILL_MAIN} in the repository`));
    }
    if (files.length > MAX_SKILL_FILES) {
      return errAsync(
        invalid(`the skill ${path} has ${files.length} Markdown files: at most ${MAX_SKILL_FILES}`),
      );
    }
    const texts = new Map<string, string>();
    for (const file of files) {
      const text = fileText(at, `${path}/${file.name}`, file, MAX_ROLE_INPUT_LENGTH);
      texts.set(file.name, yield* text);
    }
    return skillOf(path, texts).mapErr((message) => invalid(message));
  });
}

/** What a file names besides itself, with git's ids. */
function dependencies(
  at: Snapshot,
  { prompt_file, skill }: Pick<RepoAutomationFile, 'prompt_file' | 'skill'>,
): ResultAsync<Omit<DefinitionSources, 'file'>, ReadError> {
  return safeTry(async function* () {
    const found: Omit<DefinitionSources, 'file'> = {};
    if (prompt_file) {
      const entry = yield* at.entry(prompt_file).mapErr(hostFailed);
      if (!entry) return errAsync(invalid(`${prompt_file} is not in the repository`));
      found.prompt = { path: prompt_file, oid: entry.oid };
    }
    if (skill) {
      const entry = yield* at.entry(skill).mapErr(hostFailed);
      if (entry?.type !== 'dir') {
        const what = entry ? 'is not a folder' : 'is not in the repository';
        return errAsync(invalid(`the skill ${skill} ${what}`));
      }
      found.skill = { path: skill, oid: entry.oid };
    }
    return ok(found);
  });
}

function readDefinition(
  at: Snapshot,
  path: string,
  entry: RepoEntry,
): ResultAsync<ReadFile, ReadError> {
  return safeTry(async function* () {
    const parsed = parseRepoFile(yield* fileText(at, path, entry, MAX_DEFINITION_BYTES));
    if (parsed.isErr()) return errAsync<ReadFile, ReadError>({ invalid: parsed.error });
    const { prompt: inline, prompt_file, skill: skillPath, ...rest } = parsed.value;
    const named = <T>(read: ResultAsync<T, ReadError>) =>
      read.mapErr((error) =>
        'invalid' in error ? invalid(error.invalid.message, rest.id) : error,
      );
    const needs = yield* named(dependencies(at, parsed.value));
    const prompt = prompt_file
      ? yield* named(
          at
            .entry(prompt_file)
            .mapErr(hostFailed)
            .andThen((file) => fileText(at, prompt_file, file, MAX_ROLE_INPUT_LENGTH)),
        )
      : (inline ?? '');
    const skill = skillPath ? yield* named(readSkill(at, skillPath)) : undefined;
    const sources: DefinitionSources = { file: entry.oid, ...needs };
    return ok<ReadFile>({
      path,
      state: 'valid',
      definition: { ...rest, prompt, ...(skill && { skill }) },
      sources: JSON.stringify(sources),
      version: versionOf(sources),
    });
  });
}

/** Whether nothing `last` was read from has changed. */
function isUnchanged(
  at: Snapshot,
  entry: RepoEntry,
  { sources }: { sources: DefinitionSources },
): ResultAsync<boolean, HostCallError> {
  if (sources.file !== entry.oid) return okAsync(false);
  return ResultAsync.combine(
    [sources.prompt, sources.skill].flatMap((source) =>
      source ? [at.entry(source.path).map((now) => now?.oid === source.oid)] : [],
    ),
  ).map((same) => same.every(Boolean));
}

function readFile(
  at: Snapshot,
  entry: RepoEntry,
  lastRead: LastRead,
): ResultAsync<ReadFile, HostCallError> {
  const path = `${REPO_AUTOMATIONS_DIR}/${entry.name}`;
  const last = lastRead.get(path);
  const same = last ? isUnchanged(at, entry, last) : okAsync<boolean, HostCallError>(false);
  return same.andThen((unchanged) =>
    unchanged && last
      ? okAsync<ReadFile, HostCallError>({ path, state: 'unchanged', id: last.id })
      : readDefinition(at, path, entry).orElse((error) =>
          'host' in error
            ? errAsync(error.host)
            : okAsync<ReadFile, HostCallError>({ path, state: 'invalid', error: error.invalid }),
        ),
  );
}

/** Every definition of the folder at `sha`, or why the folder as a whole is not read. */
export function readDefinitions(
  host: DefinitionHost,
  reader: FactoryRepoReader,
  sha: string,
  lastRead: LastRead,
): ResultAsync<ReadFile[], HostCallError> {
  const at = snapshot(host, reader, sha);
  return at.folder(REPO_AUTOMATIONS_DIR).andThen((entries) => {
    const files = (entries ?? []).filter(
      ({ name, type }) => type !== 'dir' && /\.ya?ml$/.test(name),
    );
    if (files.length > MAX_DEFINITIONS) {
      const message = `${REPO_AUTOMATIONS_DIR} has ${files.length} files: at most ${MAX_DEFINITIONS}`;
      return errAsync<ReadFile[], HostCallError>({ kind: 'invalid', message });
    }
    return ResultAsync.combine(files.map((file) => readFile(at, file, lastRead)));
  });
}
