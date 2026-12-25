/**
 * A Grok plugin that sends every command, edit and MCP call to the permission
 * prompt, for the modes in which funny asks before each of them.
 *
 * Grok alone does not: it runs commands it holds to be safe (`ls`, `echo`,
 * `touch`, …) and whatever the repository's or the user's own allow rules name.
 * A `PreToolUse` hook that answers `ask` wins over both. `--plugin-dir` loads it
 * for one agent process, so nothing is written to the user's Grok settings.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { ResultAsync } from 'neverthrow';

/** The tools the mode asks about, by Grok's names. */
const ASKED_TOOLS = ['run_terminal_command', 'search_replace', 'write', 'use_tool'];

const HOOKS = {
  hooks: {
    PreToolUse: [
      {
        matcher: ASKED_TOOLS.join('|'),
        hooks: [
          {
            type: 'command',
            command: `echo '{"decision":"ask","reason":"funny asks before each action"}'`,
          },
        ],
      },
    ],
  },
};

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/** Write the plugin to a private temporary directory and return its path. */
export function writeGrokAskPlugin(): ResultAsync<string, Error> {
  const write = async () => {
    // mkdtemp makes the directory readable by this user only.
    const dir = await mkdtemp(join(tmpdir(), 'funny-grok-'));
    await mkdir(join(dir, 'hooks'));
    await writeFile(join(dir, 'hooks', 'hooks.json'), JSON.stringify(HOOKS));
    return dir;
  };
  return ResultAsync.fromPromise(write(), toError);
}

export function removeGrokAskPlugin(dir: string): ResultAsync<void, Error> {
  return ResultAsync.fromPromise(rm(dir, { recursive: true, force: true }), toError);
}
