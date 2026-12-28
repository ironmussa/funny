/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * What the device tools of both systems share (`device-tools.ts` for Android,
 * `ios-tools.ts`): a thread's refs and captures, and how a screen, a place on it
 * and a picture are given to the agent.
 */

import { writeFileSync } from 'fs';
import { join } from 'path';

import { errAsync, type ResultAsync } from 'neverthrow';

import type { DeviceActArgs } from './device-act-args.js';
import type { DeviceToolError } from './device-adb.js';
import type { DeviceUiRef, ParsedDeviceTree } from './device-tree.js';

export type DeviceToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface DeviceToolContext {
  userId: string;
  threadId: string;
  assetsDir?: string;
  cwd?: string;
}

export type ToolResult = ResultAsync<DeviceToolContent[], DeviceToolError>;

interface ThreadDeviceState {
  serial: string | null;
  refs: Map<string, DeviceUiRef>;
  screenshotSeq: number;
}

const threadStates = new Map<string, ThreadDeviceState>();

export function stateOf(threadId: string): ThreadDeviceState {
  let state = threadStates.get(threadId);
  if (!state) {
    state = { serial: null, refs: new Map(), screenshotSeq: 0 };
    threadStates.set(threadId, state);
  }
  return state;
}

export const resetThreadStates = (): void => threadStates.clear();

export function text(value: string): DeviceToolContent {
  return { type: 'text', text: value };
}

export function fail(
  code: DeviceToolError['code'],
  message: string,
): ResultAsync<never, DeviceToolError> {
  return errAsync({ code, message });
}

/** The screen as text for the agent, whose refs become the thread's. */
export function showScreen(
  ctx: DeviceToolContext,
  serial: string,
  read: ParsedDeviceTree & { keyboardShown: boolean },
): string {
  stateOf(ctx.threadId).refs = read.refs;
  const notes = [
    read.truncated && ' (truncated)',
    read.keyboardShown && ' · the keyboard is open; its keys are left out',
  ].filter(Boolean);
  return `Device ${serial} · ${read.refs.size} refs${notes.join('')}\n${read.text}`;
}

/** A read failed: the refs name places of a screen that may be gone, and a tap must not use them. */
export function forgetRefs(ctx: DeviceToolContext): void {
  stateOf(ctx.threadId).refs = new Map();
}

export function resolvePoint(
  ctx: DeviceToolContext,
  args: Pick<DeviceActArgs, 'ref' | 'x' | 'y'>,
): { point: { x: number; y: number }; label: string } | DeviceToolError {
  if (args.ref) {
    const found = stateOf(ctx.threadId).refs.get(args.ref);
    if (!found) {
      return {
        code: 'stale-ref',
        message: `${args.ref} is not in this thread's latest device_snapshot. Run device_snapshot again.`,
      };
    }
    return { point: { x: found.x, y: found.y }, label: `${args.ref} (${found.label})` };
  }
  if (args.x !== undefined && args.y !== undefined) {
    return { point: { x: args.x, y: args.y }, label: `(${args.x}, ${args.y})` };
  }
  return {
    code: 'invalid-arguments',
    message: 'Provide ref (from device_snapshot) or both x and y coordinates.',
  };
}

/** A capture for the agent, saved for the chat when the thread has a folder for it. */
export function showScreenshot(
  ctx: DeviceToolContext,
  serial: string,
  png: Buffer,
): DeviceToolContent[] {
  const state = stateOf(ctx.threadId);
  state.screenshotSeq += 1;
  let savedNote = `Captured screenshot from ${serial} (${png.length} bytes).`;
  if (ctx.assetsDir) {
    const filePath = join(ctx.assetsDir, `device-${ctx.threadId}-${state.screenshotSeq}.png`);
    writeFileSync(filePath, png);
    savedNote = `Captured screenshot from ${serial}.\nSaved to: ${filePath}\nMarkdown preview: ![device screenshot](${filePath})`;
  }
  return [text(savedNote), { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }];
}
