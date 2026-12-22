/**
 * The apps `desktop_launch` may open: the ones installed on the desktop, found
 * by the name the user sees or their entry id. agent-desktop itself also takes
 * a path or a bare command with arguments, which would make the tool a shell
 * for a thread that has none, so what the agent wrote never reaches it as is.
 *
 * A terminal, a shell or an interpreter is refused by its entry too: opening
 * one and typing into it is a shell as well.
 */
import { existsSync, readdirSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { basename, join } from 'path';

import { err, ok, type Result } from 'neverthrow';

import { binaryPlistString } from './binary-plist.js';
import type { DesktopToolError } from './desktop-cli.js';

/** An installed app, as far as the launch is concerned. */
export interface InstalledApp {
  /** What agent-desktop is given: names exactly this app. */
  launchId: string;
  /** The names an agent may use: entry id, bundle id, shown name. */
  names: string[];
  /** Whether it is a terminal, a shell or an interpreter. */
  runsCommands: boolean;
}

/** Arguments an app may be started with: they change nothing it runs or opens. */
export const LAUNCH_ARGS = ['--force-renderer-accessibility', '--new-window'] as const;

/** Terminals: they run what is typed into them. */
const TERMINALS =
  /^(?:.*term(?:inal)?(?:emulator)?|iterm2?|konsole|kitty|alacritty|ghostty|warp(?:-terminal)?|tilix|guake|yakuake|terminator|terminology|foot(?:client)?|tabby|hyper|ptyxis|kgx|(?:gnome-)?console|windows terminal|wt|command prompt|script editor|automator|git (?:bash|cmd))$/i;

/** Shells and interpreters: they run what they are given. */
const INTERPRETERS =
  /^(?:(?:ba|z|da|fi|k|c|tc)?sh|pwsh|(?:windows )?powershell.*|cmd|python[\d.]*w?|perl|ruby|node|bun|deno|php|lua[\d.]*|osascript|wscript|cscript|mshta|rundll32)$/i;

function bareName(name: string): string {
  return basename(name).replace(/\.(?:exe|app|desktop|lnk)$/i, '');
}

function isCommandProgram(name: string): boolean {
  return TERMINALS.test(bareName(name)) || INTERPRETERS.test(bareName(name));
}

// ── Linux: desktop entries ──────────────────────────────────

/**
 * Whether an `Exec=` line opens a terminal or a bare interpreter. An app that
 * is a script (`python3 /usr/share/app/main.py`) is an app: the agent cannot
 * change what it runs.
 */
function execRunsCommands(exec: string): boolean {
  const words = (exec.match(/"[^"]*"|\S+/g) ?? []).map((word) => word.replace(/^"|"$/g, ''));
  const start = words.findIndex((word) => basename(word) !== 'env' && !/^\w+=/.test(word));
  if (start === -1) return true;
  const program = bareName(words[start]);
  const ownArgs = words.slice(start + 1).filter((word) => !/^%\w$/.test(word));
  return TERMINALS.test(program) || (INTERPRETERS.test(program) && ownArgs.length === 0);
}

/** The app a `.desktop` file describes, or null when it is hidden or no app. */
export function parseDesktopEntry(path: string, content: string): InstalledApp | null {
  const main = content.split(/^\[(?!Desktop Entry\])/m)[0];
  const field = (key: string) => new RegExp(`^${key}\\s*=\\s*(.*)$`, 'm').exec(main)?.[1].trim();
  if (field('Type') !== 'Application' || field('Hidden') === 'true') return null;
  const exec = field('Exec');
  const name = field('Name');
  if (!exec || !name) return null;
  // The desktop shows the name in the user's language.
  const shown = [...main.matchAll(/^Name\[[^\]]+\]\s*=\s*(.+)$/gm)].map((match) => match[1].trim());
  const file = basename(path);
  const id = file.replace(/\.desktop$/, '');
  return {
    launchId: path,
    names: [...new Set([file, id, name, ...shown])],
    runsCommands:
      field('Terminal') === 'true' ||
      (field('Categories') ?? '').split(';').includes('TerminalEmulator') ||
      execRunsCommands(exec) ||
      [name, ...shown, id.split('.').at(-1) ?? id].some(isCommandProgram),
  };
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function linuxApps(home: string): InstalledApp[] {
  const dataHome = process.env.XDG_DATA_HOME || join(home, '.local/share');
  const dataDirs = [
    dataHome,
    ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'),
    // A runner started as a service has no session's XDG_DATA_DIRS, which names these.
    join(home, '.local/share/flatpak/exports/share'),
    '/var/lib/flatpak/exports/share',
    '/var/lib/snapd/desktop',
  ];
  return [...new Set(dataDirs.filter(Boolean))].flatMap((base) => {
    const dir = join(base, 'applications');
    return listDir(dir)
      .filter((file) => file.endsWith('.desktop'))
      .flatMap((file) => {
        try {
          const app = parseDesktopEntry(join(dir, file), readFileSync(join(dir, file), 'utf8'));
          return app ? [app] : [];
        } catch {
          return [];
        }
      });
  });
}

// ── macOS: application bundles ──────────────────────────────

function macApps(): InstalledApp[] {
  const roots = ['/Applications', '/System/Applications', join(homedir(), 'Applications')];
  return [...roots, ...roots.map((root) => join(root, 'Utilities'))].flatMap((root) =>
    listDir(root)
      .filter((file) => file.endsWith('.app'))
      .map((file) => {
        const name = file.replace(/\.app$/, '');
        const bundleId = bundleIdOf(join(root, file));
        return {
          launchId: name,
          names: bundleId ? [name, file, bundleId] : [name, file],
          runsCommands: isCommandProgram(name),
        };
      }),
  );
}

/** The bundle id in an app's `Info.plist`, stored as text or in the binary format. */
function bundleIdOf(app: string): string | null {
  const plist = join(app, 'Contents', 'Info.plist');
  if (!existsSync(plist)) return null;
  const content = readFileSync(plist);
  if (content.subarray(0, 6).toString('latin1') === 'bplist') {
    return binaryPlistString(content, 'CFBundleIdentifier');
  }
  const text = content.toString('utf8');
  return /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(text)?.[1] ?? null;
}

// ── Windows: Start menu shortcuts ───────────────────────────

function windowsApps(): InstalledApp[] {
  const roots = [process.env.ProgramData, process.env.APPDATA].flatMap((base) =>
    base ? [join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs')] : [],
  );
  const shortcuts = (dir: string, depth: number): string[] =>
    listDir(dir).flatMap((file) => {
      if (file.toLowerCase().endsWith('.lnk')) return [file.slice(0, -'.lnk'.length)];
      return depth > 0 ? shortcuts(join(dir, file), depth - 1) : [];
    });
  return roots
    .flatMap((root) => shortcuts(root, 2))
    .map((name) => ({ launchId: name, names: [name], runsCommands: isCommandProgram(name) }));
}

export function installedApps(
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): InstalledApp[] {
  if (platform === 'darwin') return macApps();
  if (platform === 'win32') return windowsApps();
  return linuxApps(home);
}

/** What agent-desktop is asked to launch for the agent's `app` and `args`, or why not. */
export function resolveLaunch(
  app: string,
  args: readonly string[],
  apps: readonly InstalledApp[],
): Result<string[], DesktopToolError> {
  const refuse = (message: string) => err({ code: 'invalid-arguments' as const, message });
  const unknownArg = args.find((arg) => !LAUNCH_ARGS.some((known) => known === arg));
  if (unknownArg !== undefined) {
    return refuse(`desktop_launch only passes ${LAUNCH_ARGS.join(' or ')} to an app.`);
  }
  const wanted = app.trim().toLowerCase();
  // In order: a user's own entry comes before the system's one of the same name.
  const found = apps.find((candidate) =>
    candidate.names.some((name) => name.toLowerCase() === wanted),
  );
  if (!found) {
    return refuse(
      `No installed app is named ${JSON.stringify(app)}. Use the name the desktop shows, or its entry id; a path or a command is not an app.`,
    );
  }
  if (found.runsCommands) {
    return refuse(`desktop_launch does not open ${JSON.stringify(app)}: it runs commands.`);
  }
  return ok(['launch', found.launchId, ...args.map((arg) => `--arg=${arg}`)]);
}
