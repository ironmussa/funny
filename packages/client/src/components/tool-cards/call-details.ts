import type { JsonObject, JsonValue } from '@funny/shared/json';
import { isNumber, isString } from '@funny/shared/lib/value-guards';

import { unwrapShellCommand } from './format-utils';

/** The words of a field, or null when it is missing, blank or not text. */
function words(value: JsonValue | undefined): string | null {
  return isString(value) ? value.trim() || null : null;
}

function positive(value: JsonValue | undefined): number | null {
  return isNumber(value) && value > 0 ? value : null;
}

/**
 * Whether a description only repeats the command: whole, cut short, or with
 * more after it (Gemini's title is the command, its folder and its description).
 */
function repeatsCommand(description: string, command: string | null): boolean {
  if (!command) return false;
  const start = description.replace(/(?:…|\.{3})$/, '').trimEnd();
  return [command, unwrapShellCommand(command).trim()].some(
    (text) => text.startsWith(start) || start.startsWith(text),
  );
}

/**
 * What the agent says a Bash call does, or null. Claude sends it as
 * `description`. Antigravity puts the command there and its own words in
 * `toolSummary`.
 */
export function bashDescription(parsed: JsonObject): string | null {
  const command = words(parsed.command);
  const candidates = [words(parsed.description), words(parsed.toolSummary)];
  return candidates.find((text) => text && !repeatsCommand(text, command)) ?? null;
}

/** The names providers give "do not wait for it": Claude's, Gemini's, Antigravity's. */
const BACKGROUND_KEYS = ['run_in_background', 'is_background', 'IsDaemon'];

function runsInBackground(parsed: JsonObject): boolean {
  return BACKGROUND_KEYS.some((key) => parsed[key] === true);
}

/** The options a Bash call was made with; empty when the agent did not set them. */
export function bashOptions(parsed: JsonObject) {
  return {
    timeoutMs: positive(parsed.timeout),
    background: runsInBackground(parsed),
    unsandboxed: parsed.dangerouslyDisableSandbox === true,
  };
}

/** The kind of subagent a call starts, its model and whether the agent waits for it. */
export function subagentOptions(parsed: JsonObject) {
  return {
    type: words(parsed.subagent_type) ?? words(parsed.TypeName),
    model: words(parsed.model),
    background: runsInBackground(parsed),
  };
}

/**
 * The part of a file a Read call asked for: "1–80", "200–" (to the end), a
 * PDF's pages; null for the whole file. Claude and pi send `offset` and
 * `limit`, Antigravity `StartLine` and `EndLine`.
 */
export function readRange(parsed: JsonObject): { unit: 'lines' | 'pages'; range: string } | null {
  const pages = words(parsed.pages);
  if (pages) return { unit: 'pages', range: pages };
  const start = positive(parsed.offset) ?? positive(parsed.StartLine);
  const limit = positive(parsed.limit);
  const end = limit === null ? positive(parsed.EndLine) : (start ?? 1) + limit - 1;
  if (start === null && end === null) return null;
  return { unit: 'lines', range: `${start ?? 1}–${end ?? ''}` };
}

/** Tools without a card of their own whose summary is a sentence the agent wrote, and its field. */
const WORDED_TOOLS = new Map([
  ['Monitor', 'description'],
  ['ScheduleWakeup', 'reason'],
  ['SendMessage', 'summary'],
  ['TaskCreate', 'subject'],
  ['Tool', 'toolSummary'],
]);

/** Whether the header summary of a generic card is the agent's own words, not an input's value. */
export function isAgentWorded(name: string, parsed: JsonObject): boolean {
  const key = WORDED_TOOLS.get(name);
  return key !== undefined && words(parsed[key]) !== null;
}
