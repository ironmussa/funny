/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 * @domain depends: agent-desktop CLI, WSBroker
 *
 * The operations behind the `funny_desktop` MCP server. Each acts on the
 * desktop of the runner's user through `agent-desktop` (see desktop-cli.ts):
 * read an app's accessibility tree, act on an element by ref, launch an app,
 * wait. `ctx.threadId` / `ctx.userId` come from the spawn, never the model.
 *
 * The user watches it in funny: every call emits `desktop-session:action`
 * (what the agent did, on which element) and, after a call that may change
 * the screen, `desktop-session:frame` with a capture of the display saved in
 * the user's assets directory. Both are addressed to the runner owner only.
 *
 * One desktop per user: the thread that acted last holds it for HOLD_MS, and
 * another thread's calls answer `desktop-busy` meanwhile.
 *
 * Every call runs in the user's agent-desktop session (desktop-overlay.ts).
 * Before a call that changes the screen, the session's cursor overlay shows
 * the agent's cursor and the call's label on the user's real screen, unless
 * the user turned it off (`ctx.desktopCursor === false`).
 */

import { readFileSync, unlinkSync } from 'fs';
import { join } from 'path';

import { DESKTOP_HOLD_MS, type WSDesktopActionData, type WSDesktopFrameData } from '@funny/shared';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { wsBroker } from '../ws-broker.js';
import { installedApps, LAUNCH_ARGS, resolveLaunch } from './desktop-apps.js';
import { runDesktop, type DesktopToolError, type RunDesktopOptions } from './desktop-cli.js';
import { desktopOverlays } from './desktop-overlay.js';
import {
  actionDataSchema,
  anyDataSchema,
  listAppsDataSchema,
  listWindowsDataSchema,
  snapshotDataSchema,
  statusDataSchema,
} from './desktop-schemas.js';
import { desktopStream } from './desktop-stream.js';
import {
  describeRef,
  hasHiddenWebContent,
  renderTree,
  snapshotIdOf,
  type DesktopNode,
  type RefLabel,
} from './desktop-tree.js';
import { captureWindowShot } from './desktop-window-shot.js';

const NS = 'desktop-tools';
const MAX_SNAPSHOT_CHARS = 40_000;
/** GTK4 drops a second click on one button within ~250 ms; let the UI settle. */
const SETTLE_MS = 350;
const HOLD_MS = DESKTOP_HOLD_MS;
const MAX_WAIT_MS = 60_000;
const FRAMES_KEPT = 3;

export type DesktopToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface DesktopToolContext {
  userId: string;
  threadId: string;
  /** Per-user previewable assets dir: frames and screenshots are saved here. */
  assetsDir?: string;
  /**
   * False when the user turned off the panel's screen captures in Preferences
   * (`desktopFramesEnabled`, read at each agent start). `desktop_screenshot`,
   * which the agent asks for, still works.
   */
  desktopFrames?: boolean;
  /**
   * False when the user turned off the agent's cursor on their screen in
   * Preferences (`desktopCursorEnabled`, read at each agent start).
   */
  desktopCursor?: boolean;
  /**
   * True when the user allowed headed actions in Preferences
   * (`desktopHeadedEnabled`, off by default, read at each agent start): a
   * `desktop_act` with `headed: true` may then move their real mouse, type
   * with their keyboard and bring the window to the front.
   */
  desktopHeaded?: boolean;
  /**
   * True for the desktop of the thread's own sandbox: there is no user in front
   * of it to warn, to ask, or to pick a window.
   */
  desktopSandbox?: boolean;
  /**
   * False for a start without a shell (`deniesShell`): `desktop_launch`, which
   * starts programs, is not listed.
   */
  desktopLaunch?: boolean;
}

type ToolResult = ResultAsync<DesktopToolContent[], DesktopToolError>;

/** `runDesktop` in the user's session. */
type SessionCli = <S extends z.ZodType>(
  args: string[],
  schema: S,
  options?: Omit<RunDesktopOptions, 'session'>,
) => ResultAsync<z.output<S>, DesktopToolError>;

// ── State ───────────────────────────────────────────────────

interface ThreadDesktopState {
  snapshotId: string | null;
  refs: Map<string, RefLabel>;
  app?: string;
  seq: number;
  frames: string[];
}

const threads = new Map<string, ThreadDesktopState>();
/** userId → the thread holding the user's desktop and when it last acted. */
const holders = new Map<string, { threadId: string; at: number }>();
/** userId → the threads whose agent used that user's desktop, until each is deleted. */
const threadsByUser = new Map<string, Set<string>>();
/** userId → why frames cannot be captured (consent denied, no display). */
const framesUnavailable = new Map<string, string>();
const frameInFlight = new Set<string>();

function stateOf(threadId: string): ThreadDesktopState {
  let s = threads.get(threadId);
  if (!s) {
    s = { snapshotId: null, refs: new Map(), seq: 0, frames: [] };
    threads.set(threadId, s);
  }
  return s;
}

/** Forget a thread (deleted) and release the desktop if it held it. */
export function releaseDesktopThread(threadId: string): void {
  threads.delete(threadId);
  for (const [userId, holder] of holders) {
    if (holder.threadId === threadId) holders.delete(userId);
  }
  for (const used of threadsByUser.values()) used.delete(threadId);
}

/**
 * The user's threads whose agent used the desktop since this runner started.
 * The sidebar marks them, as it marks the threads with a live browser; the
 * client asks on every connect, since realtime events are not replayed.
 */
export function desktopThreadsOf(userId: string): string[] {
  return [...(threadsByUser.get(userId) ?? [])];
}

/** Reset every piece of state (tests). */
export function resetDesktopTools(): void {
  threads.clear();
  holders.clear();
  threadsByUser.clear();
  framesUnavailable.clear();
  frameInFlight.clear();
  desktopOverlays.reset();
}

function claimDesktop(ctx: DesktopToolContext): DesktopToolError | null {
  const now = Date.now();
  const holder = holders.get(ctx.userId);
  if (holder && holder.threadId !== ctx.threadId && now - holder.at < HOLD_MS) {
    return {
      code: 'desktop-busy',
      message: `Another thread is using the desktop. Try again in ${Math.ceil((HOLD_MS - (now - holder.at)) / 1000)} s, or ask the user.`,
    };
  }
  holders.set(ctx.userId, { threadId: ctx.threadId, at: now });
  let used = threadsByUser.get(ctx.userId);
  if (!used) {
    used = new Set();
    threadsByUser.set(ctx.userId, used);
  }
  used.add(ctx.threadId);
  return null;
}

// ── Events for the panel ────────────────────────────────────

function emitAction(
  ctx: DesktopToolContext,
  data: Omit<WSDesktopActionData, 'threadId' | 'seq' | 'at'>,
): number {
  const s = stateOf(ctx.threadId);
  s.seq += 1;
  const origin = ctx.desktopSandbox ? { sandbox: true as const } : {};
  wsBroker.emitToUser(ctx.userId, {
    type: 'desktop-session:action',
    threadId: '',
    data: { ...data, ...origin, threadId: ctx.threadId, seq: s.seq, at: Date.now() },
  });
  return s.seq;
}

function emitFrame(ctx: DesktopToolContext, data: Omit<WSDesktopFrameData, 'threadId' | 'at'>) {
  wsBroker.emitToUser(ctx.userId, {
    type: 'desktop-session:frame',
    threadId: '',
    data: { ...data, threadId: ctx.threadId, at: Date.now() },
  });
}

/**
 * Capture the display after an action, for the panel. Never blocks the tool:
 * runs after it answered, one capture per user at a time (a capture asked
 * while one runs is skipped). Turned off by the user in Preferences
 * (`ctx.desktopFrames === false`). On
 * Wayland the first capture shows the desktop's consent dialog; a refusal or
 * a timeout stops captures until the runner restarts, so the dialog is never
 * asked in a loop.
 */
function captureFrame(ctx: DesktopToolContext, seq: number): void {
  if (ctx.desktopFrames === false || !ctx.assetsDir) return;
  // The live stream already shows the screen.
  if (desktopStream.isLive(ctx.userId)) return;
  const unavailable = framesUnavailable.get(ctx.userId);
  if (unavailable) {
    emitFrame(ctx, { seq, unavailable });
    return;
  }
  if (frameInFlight.has(ctx.userId)) return;
  frameInFlight.add(ctx.userId);
  const path = join(ctx.assetsDir, `desktop-${ctx.threadId}-${seq}.png`);
  void runDesktop(['screenshot', path], anyDataSchema, { timeoutMs: 40_000 })
    .match(
      () => {
        const s = stateOf(ctx.threadId);
        s.frames.push(path);
        while (s.frames.length > FRAMES_KEPT) {
          const old = s.frames.shift();
          if (old) safeUnlink(old);
        }
        emitFrame(ctx, { seq, path });
      },
      (error) => {
        const reason = frameUnavailableReason(error);
        framesUnavailable.set(ctx.userId, reason);
        log.info('Desktop frame capture disabled', {
          namespace: NS,
          userId: ctx.userId,
          code: error.code,
        });
        emitFrame(ctx, { seq, unavailable: reason });
      },
    )
    .finally(() => frameInFlight.delete(ctx.userId));
}

/** What the panel says when the screen cannot be captured. */
function frameUnavailableReason(error: DesktopToolError): string {
  if (error.code === 'perm-denied') {
    return 'The desktop refused screen captures. Allow screenshots for funny in the system privacy settings to see the screen here.';
  }
  if (error.code === 'action-timeout') {
    return 'Nobody answered the screen-capture consent dialog. Answer it on the desktop, then restart the runner.';
  }
  return `Screen capture is not available: ${error.message.slice(0, 200)}`;
}

function safeUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

// ── Plumbing ────────────────────────────────────────────────

function text(value: string): DesktopToolContent {
  return { type: 'text', text: value };
}

interface Activity {
  label: string;
  app?: string;
  /** The call may have changed the screen: capture a frame after it. */
  changesScreen: boolean;
  /** The call saved this picture: show it in the panel as the call's frame. */
  savedFrame?: string;
}

/**
 * Before the call: a call that may change the screen shows the agent's cursor
 * with its label (unless the user turned it off); any other call keeps a shown
 * cursor up, since the agent is still at work.
 */
function announce(ctx: DesktopToolContext, activity: Activity): ResultAsync<void, never> {
  if (activity.changesScreen && ctx.desktopCursor !== false) {
    return desktopOverlays.showIntent(ctx.userId, activity.label);
  }
  desktopOverlays.keep(ctx.userId);
  return okAsync(undefined);
}

/**
 * Run one tool: claim the desktop, announce it on the overlay, run it in the
 * user's session, record metrics, emit the activity and (for a call that may
 * change the screen) a frame.
 */
function run(
  tool: string,
  ctx: DesktopToolContext,
  activity: Activity,
  fn: (cli: SessionCli) => ResultAsync<DesktopToolContent[], DesktopToolError>,
): ToolResult {
  const busy = claimDesktop(ctx);
  if (busy) return errAsync(busy);
  const started = Date.now();
  return desktopOverlays
    .sessionOf(ctx.userId)
    .andThen((session) =>
      announce(ctx, activity).map(
        (): SessionCli => (args, schema, options) =>
          runDesktop(args, schema, { ...options, session }),
      ),
    )
    .andThen((cli) => fn(cli))
    .map((content) => {
      metric('desktop_tool.calls', 1, {
        unit: '1',
        type: 'sum',
        attributes: { tool, outcome: 'ok' },
      });
      const seq = emitAction(ctx, { tool, label: activity.label, app: activity.app, ok: true });
      if (activity.savedFrame) emitFrame(ctx, { seq, path: activity.savedFrame });
      else if (activity.changesScreen) captureFrame(ctx, seq);
      return content;
    })
    .mapErr((error) => {
      metric('desktop_tool.calls', 1, {
        unit: '1',
        type: 'sum',
        attributes: { tool, outcome: error.code },
      });
      log.info('Desktop tool failed', {
        namespace: NS,
        tool,
        threadId: ctx.threadId,
        code: error.code,
        ms: Date.now() - started,
      });
      emitAction(ctx, {
        tool,
        label: activity.label,
        app: activity.app,
        ok: false,
        error: error.code,
      });
      return error;
    });
}

function sleep(ms: number): ResultAsync<void, DesktopToolError> {
  return ResultAsync.fromSafePromise(new Promise<void>((r) => setTimeout(r, ms)));
}

// ── desktop_status ──────────────────────────────────────────

export function desktopStatus(ctx: DesktopToolContext): ToolResult {
  return run('status', ctx, { label: 'checked the desktop', changesScreen: false }, (desktop) =>
    desktop(['status'], statusDataSchema).map((d) => {
      const lines = [
        `platform: ${d.platform ?? process.platform}`,
        `session: ${process.env.XDG_SESSION_TYPE ?? 'unknown'}${process.env.XDG_CURRENT_DESKTOP ? ` (${process.env.XDG_CURRENT_DESKTOP})` : ''}`,
        `permissions: ${JSON.stringify(d.permissions ?? {})}`,
        `surfaces: ${JSON.stringify(d.supported_surfaces ?? [])}`,
        `agent-desktop: ${d.version ?? 'unknown'}`,
      ];
      if (d.supported_surfaces?.length === 0) {
        lines.push(
          'No surfaces: the accessibility bus did not answer. The runner must run inside the user’s graphical session.',
        );
      }
      if (process.env.XDG_SESSION_TYPE === 'wayland') {
        lines.push(
          'Wayland: double click, hover, drag and window focus are not available; click, fill, select, toggle and scroll_to work.',
        );
      }
      return [text(lines.join('\n'))];
    }),
  );
}

// ── desktop_list_apps / desktop_list_windows ────────────────

export const listAppsArgs = {
  all: z
    .boolean()
    .optional()
    .describe('Include background processes (daemons, shell helpers). Default: foreground apps.'),
};

export function desktopListApps(ctx: DesktopToolContext, args: { all?: boolean }): ToolResult {
  return run('list_apps', ctx, { label: 'listed the open apps', changesScreen: false }, (desktop) =>
    desktop(['list-apps'], listAppsDataSchema).map(({ apps }) => {
      const shown = args.all ? apps : apps.filter((a) => a.presentation !== 'background');
      const lines = shown.map(
        (a) => `- ${a.name ?? '?'} (pid ${a.pid ?? '?'})${a.bundle_id ? ` ${a.bundle_id}` : ''}`,
      );
      return [text(lines.length ? lines.join('\n') : 'No apps found.')];
    }),
  );
}

export const listWindowsArgs = {
  app: z.string().min(1).optional().describe('Only this app (the name desktop_list_apps prints).'),
};

export function desktopListWindows(ctx: DesktopToolContext, args: { app?: string }): ToolResult {
  const cli = ['list-windows', ...(args.app ? ['--app', args.app] : [])];
  return run(
    'list_windows',
    ctx,
    { label: 'listed the windows', app: args.app, changesScreen: false },
    (desktop) =>
      desktop(cli, listWindowsDataSchema).map((list) => {
        const lines = list.map(
          (w) =>
            `- ${JSON.stringify(w.title ?? '')} app=${w.app_name ?? '?'} windowId=${w.id ?? '?'}${w.is_focused ? ' (focused)' : ''}${w.minimized ? ' (minimized)' : ''}`,
        );
        return [text(lines.length ? lines.join('\n') : 'No windows found.')];
      }),
  );
}

// ── desktop_launch ──────────────────────────────────────────

export const launchArgs = {
  app: z
    .string()
    .min(1)
    .describe('An installed app: the name the desktop shows, its desktop entry id or bundle id.'),
  args: z
    .array(z.enum(LAUNCH_ARGS))
    .max(LAUNCH_ARGS.length)
    .optional()
    .describe(
      'Command-line arguments for the app (e.g. --force-renderer-accessibility for Chrome).',
    ),
};

export function desktopLaunch(
  ctx: DesktopToolContext,
  args: { app: string; args?: string[] },
): ToolResult {
  const launch = resolveLaunch(args.app, args.args ?? [], installedApps());
  if (launch.isErr()) return errAsync(launch.error);
  const cli = launch.value;
  return run(
    'launch',
    ctx,
    { label: `opened ${args.app}`, app: args.app, changesScreen: true },
    (desktop) =>
      desktop(cli, anyDataSchema, { timeoutMs: 40_000 }).map(() => [
        text(`Launched ${args.app}. Take a desktop_snapshot with app="${args.app}" to see it.`),
      ]),
  );
}

// ── desktop_snapshot ────────────────────────────────────────

export const snapshotArgs = {
  app: z.string().min(1).optional().describe('App name from desktop_list_apps.'),
  windowId: z.string().min(1).optional().describe('One window, from desktop_list_windows.'),
  interactiveOnly: z
    .boolean()
    .optional()
    .describe('Only elements you can act on (default true). False also shows text and values.'),
  maxDepth: z.number().int().min(1).max(40).optional().describe('Tree depth (default 10).'),
  root: z.string().optional().describe('Start from this ref of the latest snapshot.'),
};

export function desktopSnapshot(
  ctx: DesktopToolContext,
  args: {
    app?: string;
    windowId?: string;
    interactiveOnly?: boolean;
    maxDepth?: number;
    root?: string;
  },
): ToolResult {
  if (!args.app && !args.windowId) {
    return errAsync({
      code: 'invalid-arguments',
      message: 'Give app or windowId (see desktop_list_apps / desktop_list_windows).',
    });
  }
  const cli = ['snapshot', '--compact'];
  if (args.app) cli.push('--app', args.app);
  if (args.windowId) cli.push('--window-id', args.windowId);
  if (args.interactiveOnly !== false) cli.push('-i');
  if (args.maxDepth) cli.push('--max-depth', String(args.maxDepth));
  if (args.root) cli.push('--root', args.root);
  return run(
    'snapshot',
    ctx,
    { label: `read ${args.app ?? 'a window'}`, app: args.app, changesScreen: false },
    (desktop) =>
      desktop(cli, snapshotDataSchema, { timeoutMs: 30_000 }).map((d) => {
        const rendered = renderTree(d.tree, MAX_SNAPSHOT_CHARS);
        const s = stateOf(ctx.threadId);
        s.snapshotId = d.snapshot_id ?? null;
        s.refs = rendered.refs;
        s.app = d.app ?? args.app;
        const header = `Snapshot ${s.snapshotId ?? '?'} · ${s.app ?? '?'} · ${JSON.stringify(d.window?.title ?? '')} · ${rendered.refs.size} refs${d.complete === false ? ' · INCOMPLETE (the app was still loading: snapshot again)' : ''}`;
        return [text(`${header}\n${rendered.text}${snapshotHint(d.tree, rendered.refs.size)}`)];
      }),
  );
}

/** What to tell the agent when a snapshot cannot show what it needs. */
export function snapshotHint(tree: DesktopNode | undefined, refCount: number): string {
  if (hasHiddenWebContent(tree)) {
    return (
      "\nThe page content is not exposed: every web document in this window is empty, so only the browser's own toolbar and tabs have refs (its renderer accessibility is off). " +
      'Ask the user to open chrome://accessibility (edge://accessibility in Edge) and turn on "Web accessibility", which applies at once without a restart, ' +
      'or to relaunch the browser with --force-renderer-accessibility. Do not close or relaunch it yourself. For web tasks prefer the funny_browser tools.'
    );
  }
  if (refCount === 0) {
    return '\nNo actionable elements. An Electron or Chromium app may need its accessibility turned on (GNOME: toolkit-accessibility; Chrome: --force-renderer-accessibility).';
  }
  return '';
}

// ── desktop_act ─────────────────────────────────────────────

/** The ref actions the agent may name, and the CLI command of each. */
const REF_ACTION_NAMES = [
  'click',
  'right_click',
  'double_click',
  'fill',
  'type',
  'clear',
  'select',
  'toggle',
  'check',
  'uncheck',
  'expand',
  'collapse',
  'focus',
  'scroll_to',
] as const;

const REF_ACTIONS = {
  click: 'click',
  right_click: 'right-click',
  double_click: 'double-click',
  fill: 'set-value',
  type: 'type',
  clear: 'clear',
  select: 'select',
  toggle: 'toggle',
  check: 'check',
  uncheck: 'uncheck',
  expand: 'expand',
  collapse: 'collapse',
  focus: 'focus',
  scroll_to: 'scroll-to',
} as const satisfies Record<(typeof REF_ACTION_NAMES)[number], string>;

type RefAction = (typeof REF_ACTION_NAMES)[number];
const VALUE_ACTIONS: ReadonlySet<string> = new Set(['fill', 'type', 'select']);

export const actArgs = {
  action: z
    .enum([...REF_ACTION_NAMES, 'press'])
    .describe(
      'fill sets a text field’s value (prefer it to type); type sends characters; press sends a key combo (keys) to an app.',
    ),
  ref: z.string().optional().describe('A ref (@<snapshot>:eN) from the LATEST desktop_snapshot.'),
  value: z.string().optional().describe('Text for fill / type, the option for select.'),
  keys: z.string().optional().describe('Key combo for press: return, escape, ctrl+s, shift+tab …'),
  app: z.string().optional().describe('Target app for press.'),
  headed: z
    .boolean()
    .optional()
    .describe(
      'Use the user’s real mouse and keyboard and bring the window to the front. Only after the same action without it failed or had no effect, and only if the user allowed it; tell the user you are taking their mouse.',
    ),
};

/**
 * Whether this call may run headed, or the error that refuses it. Headed only
 * when the agent asked for it AND the user allowed it in Preferences.
 */
function headedProblem(
  ctx: DesktopToolContext,
  headed: boolean | undefined,
): DesktopToolError | null {
  if (!headed || ctx.desktopHeaded === true) return null;
  return {
    code: 'policy-denied',
    message:
      'The user has not allowed headed actions. Ask them to turn on Preferences › General › "Let agents use my mouse and keyboard", or to do this step themselves.',
  };
}

/** A headless action the platform refused: say whether headed may be tried. */
function withHeadedHint(ctx: DesktopToolContext, error: DesktopToolError): DesktopToolError {
  if (error.code !== 'policy-denied') return error;
  const hint = ctx.desktopSandbox
    ? ' Retry this action with headed: true.'
    : ctx.desktopHeaded === true
      ? ' The user allows headed actions: retry this action with headed: true, telling them you are taking their mouse.'
      : ' Headed actions are off: ask the user to do this step, or to allow them in Preferences › General.';
  return { ...error, message: `${error.message}${hint}` };
}

/** The activity label of a call that moves the user's mouse says so. */
const headedLabel = (ctx: DesktopToolContext, label: string, headed: boolean | undefined) =>
  headed && !ctx.desktopSandbox ? `${label} (using your mouse)` : label;

/** Send a key combo to an app: the one given, else the app of the thread's latest snapshot. */
function pressKeys(
  ctx: DesktopToolContext,
  keys: string | undefined,
  app: string | undefined,
  headed?: boolean,
): ToolResult {
  if (!keys) return errAsync({ code: 'invalid-arguments', message: 'press needs keys.' });
  const refused = headedProblem(ctx, headed);
  if (refused) return errAsync(refused);
  const cli = ['press', keys, ...(app ? ['--app', app] : [])];
  const label = headedLabel(ctx, `pressed ${keys}`, headed);
  return run('act', ctx, { label, app, changesScreen: true }, (desktop) =>
    desktop(cli, anyDataSchema, { headed })
      .mapErr((e) => (headed ? e : withHeadedHint(ctx, e)))
      .andThen(() =>
        sleep(SETTLE_MS).map(() => [
          text(
            `Pressed ${keys}. Take a desktop_snapshot to verify the effect.${noEffectHint(ctx, headed)}`,
          ),
        ]),
      ),
  );
}

/** How the activity names a ref action; what fill and type wrote is left out. */
function refActionLabel(
  action: RefAction,
  verb: string,
  target: string,
  value: string | undefined,
): string {
  if (action === 'fill' || action === 'type') return `${verb} ${target}`;
  return `${verb} ${target}${value ? ` → ${JSON.stringify(value.slice(0, 40))}` : ''}`;
}

/** Why a ref action cannot run as asked, or null when it can. */
function refActionProblem(
  action: RefAction,
  ref: string,
  value: string | undefined,
  snapshotId: string | null,
): { code: 'invalid-arguments' | 'stale-ref'; message: string } | null {
  if (VALUE_ACTIONS.has(action) && value === undefined) {
    return { code: 'invalid-arguments', message: `${action} needs a value.` };
  }
  const sid = snapshotIdOf(ref);
  if (!sid || sid !== snapshotId) {
    return {
      code: 'stale-ref',
      message: `${ref} is not from this thread's latest snapshot. Take a new desktop_snapshot and use a ref from it.`,
    };
  }
  return null;
}

export function desktopAct(
  ctx: DesktopToolContext,
  args: {
    action: RefAction | 'press';
    ref?: string;
    value?: string;
    keys?: string;
    app?: string;
    headed?: boolean;
  },
): ToolResult {
  const s = stateOf(ctx.threadId);
  if (args.action === 'press') return pressKeys(ctx, args.keys, args.app ?? s.app, args.headed);
  const action = args.action;
  const ref = args.ref;
  if (!ref) return errAsync({ code: 'invalid-arguments', message: `${action} needs a ref.` });
  const problem = refActionProblem(action, ref, args.value, s.snapshotId);
  if (problem) return errAsync(problem);
  const refused = headedProblem(ctx, args.headed);
  if (refused) return errAsync(refused);
  const headed = args.headed;
  const target = describeRef(s.refs.get(ref), ref);
  const cli: string[] = [REF_ACTIONS[action], ref];
  if (args.value !== undefined && VALUE_ACTIONS.has(action)) cli.push(args.value);
  const verb = action.replace('_', ' ');
  const label = headedLabel(ctx, refActionLabel(action, verb, target, args.value), headed);
  return run('act', ctx, { label, app: s.app, changesScreen: true }, (desktop) =>
    desktop(cli, actionDataSchema, { headed })
      .mapErr((e) => (headed ? e : withHeadedHint(ctx, e)))
      .andThen((d) => {
        const disposition = d.disposition?.delivery;
        return sleep(SETTLE_MS).map(() => [
          text(
            `${verb} on ${target}: ${disposition ?? 'done'}. ` +
              'An action can report success and do nothing: verify with desktop_snapshot (or desktop_wait) before the next step.' +
              noEffectHint(ctx, headed),
          ),
        ]);
      }),
  );
}

/**
 * After a headless action that reported success: what to do if it changed
 * nothing (a control that only answers to a real click). Said on every
 * result, since the agent learns it had no effect only from its next snapshot.
 */
function noEffectHint(ctx: DesktopToolContext, headed: boolean | undefined): string {
  if (headed) return '';
  if (ctx.desktopSandbox) return ' If it had no effect, retry it with headed: true.';
  return ctx.desktopHeaded === true
    ? ' If it had no effect, the user allows headed actions: retry it with headed: true, telling them you are taking their mouse.'
    : ' If it had no effect, headed actions are off: ask the user to do this step, or to allow them in Preferences › General.';
}

// ── desktop_wait ────────────────────────────────────────────

export const waitArgs = {
  ms: z.number().int().min(0).max(MAX_WAIT_MS).optional().describe('Fixed pause.'),
  text: z.string().optional().describe('Wait until this text appears in the app’s tree.'),
  window: z.string().optional().describe('Wait until a window with this title appears.'),
  app: z.string().optional().describe('Scope text / window waits to this app.'),
  timeoutMs: z.number().int().min(100).max(MAX_WAIT_MS).optional(),
};

export function desktopWait(
  ctx: DesktopToolContext,
  args: { ms?: number; text?: string; window?: string; app?: string; timeoutMs?: number },
): ToolResult {
  const timeout = args.timeoutMs ?? 15_000;
  const cli = ['wait'];
  if (args.text) cli.push('--text', args.text);
  else if (args.window) cli.push('--window', args.window);
  else if (args.ms !== undefined) cli.push(String(args.ms));
  else return errAsync({ code: 'invalid-arguments', message: 'Give ms, text or window.' });
  if ((args.text || args.window) && args.app) cli.push('--app', args.app);
  if (args.text || args.window) cli.push('--timeout', String(timeout));
  const what = args.text
    ? `text ${JSON.stringify(args.text)}`
    : args.window
      ? `window ${JSON.stringify(args.window)}`
      : `${args.ms} ms`;
  return run(
    'wait',
    ctx,
    { label: `waited for ${what}`, app: args.app, changesScreen: false },
    (desktop) =>
      desktop(cli, anyDataSchema, { timeoutMs: timeout + 5_000 }).map(() => [
        text(`Done waiting for ${what}.`),
      ]),
  );
}

// ── desktop_screenshot ──────────────────────────────────────

export const screenshotArgs = {
  app: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Capture only this app’s window (the name desktop_list_apps prints), even when other windows cover it. Without it: the whole screen as it looks.',
    ),
  windowId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Capture only this window (the windowId desktop_list_windows prints). Use it when the app has several windows or instances: app alone then fails with ambiguous-target.',
    ),
  pick: z
    .boolean()
    .optional()
    .describe('With app: ask the user to pick the window again (the wrong one was captured).'),
};

/**
 * The CLI's answer when several instances of an app match `--app` (Chrome runs
 * one process per window), with what to do instead. The CLI suggests quitting
 * the other instances; the agent must not close the user's apps, so it is told
 * to name one window.
 */
export function ambiguousShotError(app: string, error: DesktopToolError): DesktopToolError {
  if (error.code !== 'ambiguous-target') return error;
  return {
    code: error.code,
    message:
      `Several windows of ${app} are open, so app alone does not say which to capture. ` +
      `Call desktop_list_windows with app="${app}" and pass the windowId of the one you want. ` +
      'Do not close or quit any of them.',
  };
}

export type ScreenshotArgs = { app?: string; windowId?: string; pick?: boolean };

/**
 * How a capture is taken: agent-desktop's own `screenshot` (the whole screen,
 * one window by id, or where nobody can pick it one app by name), or the window picker of
 * the live stream's helper (an app on Linux / macOS).
 */
export type ScreenshotPlan =
  | { kind: 'cli'; target: string[]; app?: string; label: string; oneWindow: boolean }
  | { kind: 'picker'; app: string; pick?: boolean }
  | { kind: 'refused'; error: DesktopToolError };

export function screenshotPlan(
  args: ScreenshotArgs,
  platform: NodeJS.Platform = process.platform,
  sessionType: string | undefined = process.env.XDG_SESSION_TYPE,
  sandbox = false,
): ScreenshotPlan {
  if (args.windowId) {
    // A Wayland compositor hands no window to another app: only the picker does.
    if (platform === 'linux' && sessionType === 'wayland') {
      return {
        kind: 'refused',
        error: {
          code: 'unsupported',
          message:
            'Wayland captures one window only through the desktop’s picker: pass app (and pick: true to choose again) instead of windowId.',
        },
      };
    }
    return {
      kind: 'cli',
      target: ['--window-id', args.windowId],
      app: args.app,
      label: `captured ${args.app ?? `window ${args.windowId}`}`,
      oneWindow: true,
    };
  }
  if (!args.app) {
    return { kind: 'cli', target: [], label: 'captured the screen', oneWindow: false };
  }
  // Windows: agent-desktop's own `screenshot --app` copies the window's surface
  // (even behind other windows, without raising it or moving the pointer), as a
  // PNG. No streaming helper or window picker. It picks the process by name
  // only, so an app with several instances needs windowId. The same in a sandbox
  // (X11), where nobody could answer the picker.
  if (platform === 'win32' || sandbox) {
    return {
      kind: 'cli',
      target: ['--app', args.app],
      app: args.app,
      label: `captured ${args.app}`,
      oneWindow: true,
    };
  }
  return { kind: 'picker', app: args.app, pick: args.pick };
}

/** The answer of a capture saved at `path`: the picture, and how to show it to the user. */
function shotContent(
  path: string,
  data: string,
  mimeType: string,
  note = '',
): DesktopToolContent[] {
  return [
    { type: 'image', data, mimeType },
    text(`${note}Saved to ${path}. Show it to the user in your reply as ![capture](${path}).`),
  ];
}

/**
 * agent-desktop's own `screenshot`: the whole screen as it looks, or one window
 * (shown in the panel as well).
 */
function cliShot(
  ctx: DesktopToolContext,
  assetsDir: string,
  plan: Extract<ScreenshotPlan, { kind: 'cli' }>,
): ToolResult {
  const path = join(assetsDir, `desktop-shot-${ctx.threadId}-${Date.now()}.png`);
  const activity: Activity = {
    label: plan.label,
    app: plan.app,
    changesScreen: false,
    savedFrame: plan.oneWindow ? path : undefined,
  };
  return run('screenshot', ctx, activity, (desktop) =>
    desktop(['screenshot', ...plan.target, path], anyDataSchema, { timeoutMs: 40_000 })
      .mapErr((error) => (plan.app ? ambiguousShotError(plan.app, error) : error))
      .andThen(() => {
        try {
          const data = readFileSync(path).toString('base64');
          return okAsync<DesktopToolContent[], DesktopToolError>(
            shotContent(path, data, 'image/png'),
          );
        } catch (cause) {
          return errAsync<DesktopToolContent[], DesktopToolError>({
            code: 'action-failed',
            message: `The capture was not saved: ${String(cause)}`,
          });
        }
      }),
  );
}

/**
 * Linux / macOS: one app's window through the live stream's portal/X11 helper
 * (desktop-window-shot.ts), which hands over a window other apps cannot read,
 * with a one-time picker.
 */
function pickerShot(
  ctx: DesktopToolContext,
  assetsDir: string,
  app: string,
  pick: boolean | undefined,
): ToolResult {
  const outPath = join(assetsDir, `desktop-shot-${ctx.threadId}-${Date.now()}.jpg`);
  const activity = { label: `captured ${app}`, app, changesScreen: false, savedFrame: outPath };
  return run('screenshot', ctx, activity, () =>
    captureWindowShot({ userId: ctx.userId, app, outPath, pick }).map((shot) => {
      const note = shot.picked
        ? `The user picked the ${app} window; the next captures of it will not ask while it stays open. `
        : '';
      return shotContent(shot.path, Buffer.from(shot.data).toString('base64'), 'image/jpeg', note);
    }),
  );
}

export function desktopScreenshot(ctx: DesktopToolContext, args: ScreenshotArgs = {}): ToolResult {
  if (!ctx.assetsDir) {
    return errAsync({ code: 'desktop-unavailable', message: 'No assets directory for captures.' });
  }
  const plan = screenshotPlan(args, undefined, undefined, ctx.desktopSandbox);
  if (plan.kind === 'refused') return errAsync(plan.error);
  if (plan.kind === 'picker') return pickerShot(ctx, ctx.assetsDir, plan.app, plan.pick);
  return cliShot(ctx, ctx.assetsDir, plan);
}
