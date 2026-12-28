/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-engine, device-adb
 *
 * How the screen of a device is read (openspec `agent-device-engine`, D9): by the
 * device engine, which is faster and reads a screen that moves, and by Android's
 * own `uiautomator dump` where the engine cannot. Both use UI Automation: call it
 * in `inUiTurn`. The engine works through an app on the device, and a read never
 * puts one on a phone (D11): there it is asked only when the app is already on it.
 */

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { DeviceToolError, runAdb } from './device-adb.js';
import type { EngineScreen } from './device-engine.js';
import {
  buildDeviceTree,
  type DeviceTreeOptions,
  type ParsedDeviceTree,
  parseUiAutomatorXml,
} from './device-tree.js';

const UI_DUMP_REMOTE_PATH = '/sdcard/funny-ui-dump.xml';

/** How long a device is read without the engine after it failed there. */
const ENGINE_PAUSE_MS = 60_000;

export interface ScreenReadDeps {
  runAdb: typeof runAdb;
  screen: (serial: string) => ResultAsync<EngineScreen, DeviceToolError>;
}

export interface ScreenRead extends ParsedDeviceTree {
  keyboardShown: boolean;
  /** The engine read it, so its helper app is on the device. */
  byEngine: boolean;
}

/** Until when the engine is not asked about a device, by serial. */
const pausedUntil = new Map<string, number>();

export function resetScreenReads(): void {
  pausedUntil.clear();
}

/** Whether the engine may be asked: one that just failed, or is missing, costs time on every read. */
export const engineReads = (serial: string): boolean =>
  (pausedUntil.get(serial) ?? 0) <= Date.now();

/** Read with the engine alone: quick, or an error. */
export function readWithEngine(
  serial: string,
  options: DeviceTreeOptions,
  deps: ScreenReadDeps,
): ResultAsync<ScreenRead, DeviceToolError> {
  return deps
    .screen(serial)
    .map(({ nodes, keyboardShown }) => ({
      ...buildDeviceTree(nodes, options),
      keyboardShown,
      byEngine: true,
    }))
    .mapErr((error) => {
      pausedUntil.set(serial, Date.now() + ENGINE_PAUSE_MS);
      return error;
    });
}

/** Read with the engine where it may be used (`mayUseEngine`), or with `uiautomator` when it cannot. */
export function readScreen(
  serial: string,
  options: DeviceTreeOptions,
  deps: ScreenReadDeps,
  mayUseEngine: boolean,
): ResultAsync<ScreenRead, DeviceToolError> {
  const dumped = () =>
    dumpScreen(serial, deps).map((xml) => ({
      ...parseUiAutomatorXml(xml, options),
      keyboardShown: false,
      byEngine: false,
    }));
  return mayUseEngine && engineReads(serial)
    ? readWithEngine(serial, options, deps).orElse(dumped)
    : dumped();
}

/**
 * The screen as it is now, never an earlier one: `uiautomator dump` exits 0 also
 * when it wrote nothing (a screen that never stops moving), so the last file is
 * removed first. Runs in one UI turn, since every read uses the same file.
 */
function dumpScreen(serial: string, deps: ScreenReadDeps): ResultAsync<string, DeviceToolError> {
  return deps
    .runAdb(['shell', 'rm', '-f', UI_DUMP_REMOTE_PATH], { serial })
    .andThen(() =>
      // It says why it failed on stderr, which `runAdb` drops when the exit code is 0.
      deps.runAdb(['shell', 'uiautomator', 'dump', UI_DUMP_REMOTE_PATH, '2>&1'], {
        serial,
        timeoutMs: 20_000,
      }),
    )
    .andThen((said) =>
      deps
        .runAdb(['exec-out', 'cat', UI_DUMP_REMOTE_PATH], { serial, timeoutMs: 15_000 })
        .andThen((xml) =>
          xml.includes('<hierarchy')
            ? okAsync(xml)
            : errAsync({ code: 'command-failed' as const, message: noDumpMessage(said) }),
        ),
    );
}

function noDumpMessage(said: string): string {
  const reason = said.includes('could not get idle state')
    ? 'something on it never stops moving (an animation, a timer, a video)'
    : said.trim() || 'uiautomator wrote no file';
  return `Android could not read the screen: ${reason}. The refs of the last snapshot are gone. Use device_screenshot and tap by x/y, or try again once the screen is still.`;
}
