import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Kept in the main checkout, so every worktree finds it. Git ignores it. */
const KEY_FILE = '.env.instabox.local';

/** The folder of the main checkout that `root` is a worktree of. */
function mainCheckout(root: string): string {
  const common = Bun.spawnSync(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: root,
    stderr: 'ignore',
  });
  return common.success ? dirname(common.stdout.toString().trim()) : root;
}

/**
 * The key of InstaBox: `INSTABOX_API_KEY`, else the one in the main checkout's
 * `.env.instabox.local`. A git hook, a terminal and the runner's checks have no
 * project secret in their environment, so they need the file.
 */
export function instaboxKey(
  root: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (env.INSTABOX_API_KEY) return env.INSTABOX_API_KEY;
  const file = join(mainCheckout(root), KEY_FILE);
  if (!existsSync(file)) return null;
  const line = /^\s*(?:export\s+)?INSTABOX_API_KEY=(.*)$/m.exec(readFileSync(file, 'utf8'));
  return line?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2') || null;
}
