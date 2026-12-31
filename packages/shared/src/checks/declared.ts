/**
 * The check commands a project declares in `.funny.json` `checks` (openspec
 * `declared-checks`): reading them, and recognising a shell command as one of
 * them. Pure functions, no I/O.
 */

import { z } from 'zod';

import type {
  FunnyCheckCommand,
  FunnyCheckEntry,
  FunnyProjectConfig,
} from '../types/funny-config.js';
import { CHECK_KINDS, stripPrefix, withoutReaders, type CheckKind } from './classify.js';

/** A declared check in one shape, with only the templates funny can fill. */
export interface DeclaredCheck {
  command: string;
  /** Added to the command when the request has a scope; `{}` is where it goes. */
  scope?: string;
  /** Added to the command when the request has a filter; `{}` is where it goes. */
  filter?: string;
  /** False when a run takes no place in the `checks` queue. */
  queue?: boolean;
  /** Names of the project secrets a run gets. */
  secrets?: string[];
}

export type DeclaredChecks = Partial<Record<CheckKind, DeclaredCheck>>;

/** Where a template takes the value. */
export const CHECK_VALUE = '{}';

/**
 * Why a `scope` / `filter` template cannot be used, or null when it can. funny
 * quotes the value itself, so a place inside quotes would undo that quoting.
 */
export function checkTemplateProblem(template: string): string | null {
  const [before, ...after] = template.split(CHECK_VALUE);
  if (after.length === 0) return `has no ${CHECK_VALUE}`;
  if (after.length > 1) return `has more than one ${CHECK_VALUE}`;
  return /["']/.test(before.replace(/"[^"]*"|'[^']*'/g, ''))
    ? `has ${CHECK_VALUE} inside quotes (funny quotes the value)`
    : null;
}

const normalizedCheckEntry = z.union([
  z.string().transform((command): FunnyCheckCommand => ({ command })),
  z.object({
    command: z.string(),
    scope: z.string().optional(),
    filter: z.string().optional(),
    queue: z.boolean().optional(),
    secrets: z.array(z.string()).optional(),
  }),
]);

/** A `checks` entry as `{ command, scope?, filter? }`, whichever form it was written in. */
export function normalizeCheckEntry(entry: FunnyCheckEntry): FunnyCheckCommand {
  return normalizedCheckEntry.parse(entry);
}

const usable = (template: string | undefined) =>
  template !== undefined && checkTemplateProblem(template) === null ? template.trim() : undefined;

/** The checks a config declares; a blank command or a template funny cannot fill is left out. */
export function declaredChecks(
  config: Pick<FunnyProjectConfig, 'checks'> | null | undefined,
): DeclaredChecks {
  const declared: DeclaredChecks = {};
  for (const kind of CHECK_KINDS) {
    const entry = config?.checks?.[kind];
    if (entry === undefined) continue;
    const { command, scope, filter, queue, secrets } = normalizeCheckEntry(entry);
    if (!command.trim()) continue;
    declared[kind] = { command: command.trim(), scope: usable(scope), filter: usable(filter) };
    if (queue === false) declared[kind].queue = false;
    if (secrets?.length) declared[kind].secrets = secrets;
  }
  return declared;
}

/** A shell command that is a declared check. */
export interface DeclaredMatch {
  kind: CheckKind;
  /**
   * The command to pass when the call is not just the declared one: it sets
   * variables or a time limit before it.
   */
  command?: string;
  /** The call only trimmed its output (`… 2>&1 | tail -20`). */
  trimmed: boolean;
}

export interface MatchOptions {
  /** Whether a leading `cd <dir> &&` stays in the directory the check runs in. */
  isHere?: (dir: string) => boolean;
  /** The kind that wins when several declare the same command. */
  prefer?: CheckKind;
}

const withoutStderr = (command: string) => command.trim().replace(/\s+2>&1$/, '');

/** A command as it is compared with a declared one. */
interface Call {
  whole: string;
  /** Without a `cd` to the directory the check runs in anyway. */
  own: string;
  /** The directory it moves to, when that is another one. */
  cwd?: string;
  rest: string;
}

function readCall(command: string, isHere: (dir: string) => boolean): Call {
  const whole = withoutStderr(command);
  const { cwd, body, rest } = stripPrefix(whole);
  const moves = cwd !== undefined && !isHere(cwd);
  return moves ? { whole, own: whole, cwd, rest } : { whole, own: body, rest };
}

/** Whether both run the same once variables and time limits before them are left out. */
function sameCommand(call: Call, declared: string): boolean {
  const { cwd, rest } = stripPrefix(declared);
  return call.rest === rest && call.cwd === cwd;
}

/** The declared check that is the WHOLE of `command`, or null. */
function matchWhole(
  command: string,
  declared: DeclaredChecks,
  { isHere = () => false, prefer }: MatchOptions,
): Omit<DeclaredMatch, 'trimmed'> | null {
  const call = readCall(command, isHere);
  for (const kind of prefer ? [prefer, ...CHECK_KINDS] : CHECK_KINDS) {
    const wanted = declared[kind]?.command;
    if (wanted === undefined) continue;
    if (wanted === call.own || wanted === call.whole) return { kind };
    if (sameCommand(call, wanted)) return { kind, command: call.own };
  }
  return null;
}

/**
 * The declared check a shell command runs, with or without env assignments
 * before it and readers after it; null when it is anything else, the declared
 * command with other arguments included.
 */
export function matchDeclaredCheck(
  command: string,
  declared: DeclaredChecks,
  options: MatchOptions = {},
): DeclaredMatch | null {
  const whole = matchWhole(command, declared, options);
  if (whole) return { ...whole, trimmed: false };
  const bare = withoutReaders(command);
  const match = bare === command ? null : matchWhole(bare, declared, options);
  return match && { ...match, trimmed: true };
}
