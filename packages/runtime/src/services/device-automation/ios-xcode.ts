/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Whether this runner can use iOS devices (openspec `ios-devices`): only a Mac
 * with Xcode can. Looked up on disk, never by running `xcrun`: on a Mac without
 * developer tools that opens a dialog to install them.
 */

import { existsSync } from 'fs';
import { join } from 'path';

/** Where `xcode-select` keeps its choice, and where Xcode is without one. */
const DEVELOPER_FOLDERS = [
  '/var/db/xcode_select_link',
  '/Applications/Xcode.app/Contents/Developer',
];

export function hasXcode(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): boolean {
  if (platform !== 'darwin') return false;
  const folders = env.DEVELOPER_DIR ? [env.DEVELOPER_DIR] : DEVELOPER_FOLDERS;
  // The command line tools alone have no simctl.
  return folders.some((folder) => exists(join(folder, 'usr/bin/simctl')));
}
