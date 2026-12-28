/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: ios-xcode
 *
 * The iOS simulators of this Mac, through Xcode's `simctl` (openspec
 * `ios-devices`, D2): which there are, starting and stopping one, and its log.
 * A simulator keeps its apps and data; nothing here erases or deletes one.
 */

import { execFile } from 'child_process';

import { errorMessage } from '@funny/shared/errors';
import type { IosSimulator } from '@funny/shared/ios-device';
import { parseStoredJson } from '@funny/shared/json-validation';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import type { DeviceToolError } from './device-adb.js';
import { hasXcode } from './ios-xcode.js';

const NS = 'ios-simctl';
/** An open Device panel and the reservations' scan ask at once: they share one listing. */
const LIST_FRESH_MS = 1_000;
const BOOT_TIMEOUT_MS = 60_000;
const LOG_MAX_BUFFER = 64 * 1024 * 1024;

export type RunTool = (
  command: string,
  args: string[],
  options?: { timeoutMs?: number; maxBuffer?: number },
) => ResultAsync<string, DeviceToolError>;

const runTool: RunTool = (command, args, { timeoutMs = 15_000, maxBuffer } = {}) =>
  ResultAsync.fromPromise(
    new Promise<string>((resolve, reject) => {
      execFile(
        command,
        args,
        { timeout: timeoutMs, maxBuffer: maxBuffer ?? 16 * 1024 * 1024, encoding: 'utf8' },
        (error, stdout, stderr) =>
          error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
      );
    }),
    (error): DeviceToolError => ({
      code: 'command-failed',
      message: errorMessage(error).slice(0, 600),
    }),
  );

const listSchema = z.object({
  devices: z.record(
    z.string(),
    z.array(
      z.object({
        udid: z.string(),
        name: z.string(),
        state: z.string(),
        isAvailable: z.boolean().default(true),
      }),
    ),
  ),
});

/** simctl also names the way up and down: `Booting`, `Shutting Down`. */
const STATES = new Map<string, IosSimulator['state']>([
  ['Booted', 'booted'],
  ['Shutdown', 'shutdown'],
]);

/** The iOS simulators of `simctl list devices --json`, each with a label no other has. */
export function parseSimulators(output: string): IosSimulator[] {
  const parsed = parseStoredJson(listSchema, output, 'simctl list');
  if (!parsed.ok) throw new Error(parsed.error);
  const { devices } = parsed.value;
  const found = Object.entries(devices).flatMap(([runtime, listed]) => {
    // Not a watch, a television or a headset.
    const version = /\.SimRuntime\.iOS-([\d-]+)$/.exec(runtime)?.[1].replaceAll('-', '.');
    if (!version) return [];
    return listed
      .filter(({ isAvailable }) => isAvailable)
      .map(({ udid, name, state }) => ({
        udid,
        label: `${name} (iOS ${version})`,
        state: STATES.get(state) ?? 'changing',
      }));
  });
  return found.map((simulator) => {
    const shared = found.filter(({ label }) => label === simulator.label).length > 1;
    return shared
      ? { ...simulator, label: `${simulator.label} [${simulator.udid.slice(0, 8)}]` }
      : simulator;
  });
}

/** The one an agent named: by label, by UDID, or by its name when one system has it. */
export function findSimulator(
  simulators: readonly IosSimulator[],
  asked: string,
): IosSimulator | undefined {
  const exact = simulators.find(
    ({ label, udid }) => label === asked || udid.toLowerCase() === asked.toLowerCase(),
  );
  if (exact) return exact;
  const named = simulators.filter(({ label }) => label.startsWith(`${asked} (`));
  return named.length === 1 ? named[0] : undefined;
}

export interface SimulatorLogQuery {
  /** The app's bundle id. */
  app?: string;
  /** A category or a subsystem of the app's log. */
  tag?: string;
  level?: 'V' | 'D' | 'I' | 'W' | 'E' | 'F';
  lines: number;
}

/** What `log show` takes for each level; a simulator's log has no warnings of its own. */
const LEVEL_ARGS: Record<NonNullable<SimulatorLogQuery['level']>, string[]> = {
  V: ['--info', '--debug'],
  D: ['--info', '--debug'],
  I: ['--info'],
  W: [],
  E: [],
  F: [],
};
const LEVEL_PREDICATE: Partial<Record<NonNullable<SimulatorLogQuery['level']>, string>> = {
  E: '(messageType == error OR messageType == fault)',
  F: 'messageType == fault',
};

/** `YYYY-MM-DD HH:MM:SS` in local time, as `log show --start` reads it. */
function logTime(ms: number): string {
  const at = new Date(ms);
  const two = (value: number) => String(value).padStart(2, '0');
  const day = [at.getFullYear(), two(at.getMonth() + 1), two(at.getDate())].join('-');
  return `${day} ${[at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join(':')}`;
}

export interface SimctlDeps {
  run: RunTool;
  enabled: () => boolean;
  now: () => number;
}

export function createSimctl(deps: SimctlDeps) {
  const simctl = (args: string[], options?: Parameters<RunTool>[2]) =>
    deps.run('xcrun', ['simctl', ...args], options);
  let last: { at: number; listing: ResultAsync<IosSimulator[], DeviceToolError> } | null = null;
  /** Since when a simulator's log is shown, after it was cleared. */
  const logsFrom = new Map<string, number>();

  const list = (): ResultAsync<IosSimulator[], DeviceToolError> =>
    simctl(['list', 'devices', '--json']).andThen((output) =>
      ResultAsync.fromPromise(
        (async () => parseSimulators(output))(),
        (error): DeviceToolError => ({
          code: 'command-failed',
          message: `Could not read the list of simulators: ${errorMessage(error)}`,
        }),
      ),
    );

  /** Its app's processes; the predicate names their folder, since the log knows no bundle id. */
  const appFilter = (udid: string, app: string): ResultAsync<string, DeviceToolError> =>
    simctl(['get_app_container', udid, app])
      .map((path) => `processImagePath CONTAINS "/${path.trim().split('/').at(-1)}/"`)
      .mapErr(() => ({
        code: 'invalid-arguments',
        message: `"${app}" is not installed on this simulator.`,
      }));

  return {
    /** The simulators of this Mac; none on another computer. */
    list(): ResultAsync<IosSimulator[], DeviceToolError> {
      if (!deps.enabled()) return okAsync([]);
      if (!last || deps.now() - last.at > LIST_FRESH_MS) last = { at: deps.now(), listing: list() };
      return last.listing;
    },

    /** Start one; `booted` says when it is up. */
    boot(udid: string, headless: boolean): ResultAsync<void, DeviceToolError> {
      last = null;
      return simctl(['boot', udid], { timeoutMs: BOOT_TIMEOUT_MS })
        .orElse((error) =>
          /current state: Booted/i.test(error.message) ? okAsync('') : errAsync(error),
        )
        .andThen(() => {
          last = null;
          if (headless) return okAsync('');
          // Its window is a convenience: it runs without one.
          return deps.run('open', ['-g', '-a', 'Simulator']).orElse((error) => {
            log.warn('The Simulator window did not open', { namespace: NS, error: error.message });
            return okAsync('');
          });
        })
        .map(() => undefined);
    },

    /** Whether it finished booting: `Booted` in the list comes before it answers. */
    booted: async (udid: string): Promise<boolean> =>
      (await simctl(['bootstatus', udid], { timeoutMs: 5_000 })).isOk(),

    shutdown(udid: string): ResultAsync<void, DeviceToolError> {
      last = null;
      logsFrom.delete(udid);
      return simctl(['shutdown', udid], { timeoutMs: BOOT_TIMEOUT_MS })
        .orElse((error) =>
          /current state: Shutdown/i.test(error.message) ? okAsync('') : errAsync(error),
        )
        .map(() => {
          last = null;
        });
    },

    /** The last lines of its log. */
    logs(udid: string, query: SimulatorLogQuery): ResultAsync<string, DeviceToolError> {
      const { app, tag, level, lines } = query;
      if (tag && /["\\]/.test(tag)) {
        return errAsync({ code: 'invalid-arguments', message: 'tag cannot hold a quote.' });
      }
      const from = logsFrom.get(udid);
      return (app ? appFilter(udid, app).map((filter) => [filter]) : okAsync<string[]>([])).andThen(
        (filters) => {
          if (tag) filters.push(`(category == "${tag}" OR subsystem == "${tag}")`);
          const ofLevel = level && LEVEL_PREDICATE[level];
          if (ofLevel) filters.push(ofLevel);
          const args = ['spawn', udid, 'log', 'show', '--style', 'compact'];
          args.push(...(from ? ['--start', logTime(from)] : ['--last', '5m']));
          if (level) args.push(...LEVEL_ARGS[level]);
          if (filters.length > 0) args.push('--predicate', filters.join(' AND '));
          return simctl(args, { timeoutMs: 45_000, maxBuffer: LOG_MAX_BUFFER }).map((output) =>
            output
              .trimEnd()
              .split('\n')
              .filter((line) => !line.startsWith('Timestamp '))
              .slice(-lines)
              .join('\n'),
          );
        },
      );
    },

    /** The log of a simulator cannot be emptied: what came before now is left out. */
    clearLogs(udid: string): void {
      logsFrom.set(udid, deps.now());
    },
  };
}

export type Simctl = ReturnType<typeof createSimctl>;

let own: Simctl | null = null;

/** The simulators of this runner. */
export function simctl(): Simctl {
  own ??= createSimctl({ run: runTool, enabled: hasXcode, now: Date.now });
  return own;
}
