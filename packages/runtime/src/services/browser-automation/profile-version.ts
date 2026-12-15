/**
 * Which Chromium last wrote a browser profile.
 *
 * An older Chromium cannot open a profile a newer one wrote: its databases
 * have a newer schema, and Chromium stops at a CHECK (SIGTRAP) a fraction of
 * a second after it starts. That happens when the Chromium Playwright expects
 * is gone and `resolveChromiumBinary` falls back to an older installed one.
 * Funny checks before launching, so the user gets the cause and the fix
 * instead of a bare `SIGTRAP`.
 */

import { readFile } from 'fs/promises';
import { join } from 'path';

import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { parseChromeMajor } from './user-agent.js';

const preferencesSchema = z
  .object({
    extensions: z.object({ last_chrome_version: z.string().optional() }).passthrough().optional(),
  })
  .passthrough();

async function readText(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null);
}

/**
 * Newest Chromium major version recorded in a profile, or null for a new or
 * unreadable profile. Chromium writes `Last Version` at every start, even one
 * that then crashes, so `extensions.last_chrome_version` in
 * `Default/Preferences` (written only by a run that got far enough) is read
 * too and the newest of the two wins.
 */
export async function profileChromeMajor(profileDir: string): Promise<number | null> {
  const versions: Array<number | null> = [];
  const lastVersion = await readText(join(profileDir, 'Last Version'));
  if (lastVersion) versions.push(parseChromeMajor(lastVersion));
  const prefsText = await readText(join(profileDir, 'Default', 'Preferences'));
  if (prefsText) {
    const prefs = parseStoredJson(preferencesSchema, prefsText, 'Chromium profile preferences');
    const recorded = prefs.ok ? prefs.value.extensions?.last_chrome_version : undefined;
    if (recorded) versions.push(parseChromeMajor(recorded));
  }
  const known = versions.filter((v): v is number => v !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

/** What the user sees when the runner's Chromium is older than the profile. */
export function profileDowngradeMessage(opts: {
  profileMajor: number;
  binaryMajor: number;
  binary: string;
  profileDir: string;
}): string {
  return [
    `browser-profile-newer: the browser profile was last opened by Chromium ${opts.profileMajor}, ` +
      `but the runner found Chromium ${opts.binaryMajor} (${opts.binary}). ` +
      'An older Chromium crashes on a newer profile (SIGTRAP), so it was not started.',
    'Fix: run `bunx playwright install chromium` on the runner, in the funny checkout it runs ' +
      'from, to install the Chromium it expects, then press Reconnect.',
    `Or move away the profile folder ${opts.profileDir} (its site logins are lost).`,
  ].join('\n');
}
