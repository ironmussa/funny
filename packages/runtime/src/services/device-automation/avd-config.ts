/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What an AVD's own configuration decides about how it starts. An AVD whose
 * boot option is "Cold boot" in Android Studio (`fastboot.forceColdBoot=yes`
 * in its `config.ini`) never loads nor saves its state, whatever flags it is
 * started with, so the Device panel cannot offer "save state" for it.
 *
 * Where the AVDs live: `$ANDROID_AVD_HOME`, else `$ANDROID_USER_HOME/avd`, else
 * `$ANDROID_SDK_HOME/.android/avd` (older SDKs), else `~/.android/avd`. Each
 * `<name>.ini` there names the AVD's folder (`path=`).
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** The value of `key` in an AVD's `.ini` text (`key=value` or `key = value` lines), or null. */
export function iniValue(text: string, key: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index < 0) continue;
    if (line.slice(0, index).trim() === key) return line.slice(index + 1).trim();
  }
  return null;
}

/** The folder of the AVDs' `.ini` files. */
export function avdHome(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (env.ANDROID_AVD_HOME) return env.ANDROID_AVD_HOME;
  if (env.ANDROID_USER_HOME) return join(env.ANDROID_USER_HOME, 'avd');
  if (env.ANDROID_SDK_HOME) return join(env.ANDROID_SDK_HOME, '.android', 'avd');
  return join(home, '.android', 'avd');
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

/** Whether the AVD always starts cold; false when its configuration cannot be read. */
async function forcesColdBoot(avd: string, home: string): Promise<boolean> {
  const pointer = await readText(join(home, `${avd}.ini`));
  const relative = pointer ? iniValue(pointer, 'path.rel') : null;
  const absolute = pointer ? iniValue(pointer, 'path') : null;
  // `path` first; `path.rel` (from the folder above the AVD home) when the AVDs were moved.
  const folders: string[] = [];
  if (absolute && isAbsolute(absolute)) folders.push(absolute);
  if (relative) folders.push(join(home, '..', relative));
  let config: string | null = null;
  for (const folder of folders) {
    config ??= await readText(join(folder, 'config.ini'));
  }
  return config !== null && iniValue(config, 'fastboot.forceColdBoot')?.toLowerCase() === 'yes';
}

/** The AVDs among `avds` that always start cold. */
export async function coldBootAvds(avds: readonly string[], home = avdHome()): Promise<string[]> {
  const cold = await Promise.all(avds.map((avd) => forcesColdBoot(avd, home)));
  return avds.filter((_, i) => cold[i]);
}
