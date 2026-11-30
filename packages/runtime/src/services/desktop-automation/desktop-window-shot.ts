/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: desktop-stream-helper
 *
 * A still picture of ONE app's window, for `desktop_screenshot` with `app`.
 * `agent-desktop screenshot` sees only the whole screen as it looks (on
 * Wayland nothing else may read another app's window), so an app behind the
 * browser comes out hidden. This runs the live stream's capture helper in
 * window mode for a moment instead: the desktop's ScreenCast portal hands
 * over the window even when other windows cover it, the helper crops it to
 * the window, and the first frames are kept.
 *
 * The first capture of an app shows the desktop's window picker, where the
 * user picks the window; the portal's restore token, kept per user and app
 * next to the stream's tokens, lets the next captures of that app skip it
 * while the window stays open. On X11 the user clicks the window instead
 * (xwininfo), each time.
 */

import { existsSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

import { parseStoredJson } from '@funny/shared/json-validation';
import { errAsync, Result, ResultAsync } from 'neverthrow';

import type { DesktopToolError } from './desktop-cli.js';
import {
  DESKTOP_CAPTURE_DIR,
  desktopStreamBackend,
  ensureCaptureHelper,
  fileKey,
  helperStatusSchema,
  readHelperFrames,
  spawnCaptureHelper,
  type DesktopStreamBackend,
  type HelperFrame,
  type HelperProcess,
} from './desktop-stream.js';

/** The helper crops on its first frame; the next one has the window settled. */
const FRAMES_TO_TAKE = 2;
/**
 * With a saved token nobody has to answer anything, unless the window was
 * closed since: the desktop then shows its picker again, so allow for it.
 */
const KNOWN_WINDOW_TIMEOUT_MS = 45_000;
/** The user has to pick the window in the desktop's dialog. */
const PICK_TIMEOUT_MS = 120_000;
const SHOT_WIDTH = 1600;
const SHOT_QUALITY = 85;

export interface WindowShotRequest {
  userId: string;
  /** The app's name, as desktop_list_apps prints it: keys its restore token. */
  app: string;
  /** Where the JPEG is written. */
  outPath: string;
  /** Forget the window picked before and ask the user again. */
  pick?: boolean;
}

export interface WindowShot {
  path: string;
  width: number;
  height: number;
  data: Uint8Array;
  /** The user was asked to pick the window this time. */
  picked: boolean;
}

export interface WindowShotDeps {
  spawnHelper?: (args: string[]) => HelperProcess;
  backend?: () => DesktopStreamBackend | null;
  dataDir?: string;
  /** Timeouts (tests). */
  knownWindowTimeoutMs?: number;
  pickTimeoutMs?: number;
}

/** The restore token of one user's window of one app. */
function tokenFileFor(dataDir: string, userId: string, app: string): string {
  return join(dataDir, `${fileKey(userId)}.app-${fileKey(app.toLowerCase())}.token`);
}

/** The helper's last `stopped` reason, read from its stderr. */
async function readStopReason(stderr: ReadableStream<Uint8Array>): Promise<string | undefined> {
  const decoder = new TextDecoder();
  let buffered = '';
  let reason: string | undefined;
  try {
    for await (const chunk of stderr) {
      buffered += decoder.decode(chunk, { stream: true });
      let newline = buffered.indexOf('\n');
      while (newline >= 0) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf('\n');
        if (!line.startsWith('{')) continue;
        const parsed = parseStoredJson(helperStatusSchema, line, 'desktop window shot status');
        if (parsed.ok && parsed.value.state === 'stopped' && parsed.value.reason) {
          reason = parsed.value.reason.slice(0, 300);
        }
      }
      if (buffered.length > 8_192) buffered = buffered.slice(-8_192);
    }
  } catch {
    // The helper exited.
  }
  return reason;
}

/** Run the helper until it has sent FRAMES_TO_TAKE frames, it stopped, or the time ran out. */
function takeFrame(
  proc: HelperProcess,
  timeoutMs: number,
): Promise<{ frame?: HelperFrame; reason?: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let last: HelperFrame | undefined;
    let count = 0;
    let settled = false;
    const stopReason = readStopReason(proc.stderr);
    const done = (timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        proc.kill('SIGTERM');
      } catch {
        // Already gone.
      }
      if (last) {
        resolve({ frame: last, timedOut: false });
        return;
      }
      void stopReason.then((reason) => resolve({ reason, timedOut }));
    };
    const timer = setTimeout(() => done(true), timeoutMs);
    void readHelperFrames(proc.stdout, (frame) => {
      // A JPEG only: the shot asks the helper for JPEG frames.
      if (frame.kind !== 0) return true;
      last = { ...frame, payload: frame.payload.slice() };
      count += 1;
      if (count < FRAMES_TO_TAKE) return true;
      done(false);
      return false;
    }).then(() => done(false));
  });
}

/** Capture one app's window into `outPath` (JPEG). */
export function captureWindowShot(
  request: WindowShotRequest,
  deps: WindowShotDeps = {},
): ResultAsync<WindowShot, DesktopToolError> {
  const backend = (deps.backend ?? (() => desktopStreamBackend()))();
  if (!backend) {
    return errAsync({
      code: 'unsupported',
      message: 'This runner has no graphical session whose windows can be captured.',
    });
  }
  const dataDir = deps.dataDir ?? DESKTOP_CAPTURE_DIR;
  const helper = ensureCaptureHelper(dataDir);
  if (!helper) {
    return errAsync({
      code: 'action-failed',
      message: 'The runner could not write the capture helper.',
    });
  }
  const tokenFile = tokenFileFor(dataDir, request.userId, request.app);
  if (request.pick) rmSync(tokenFile, { force: true });
  const picking = backend === 'x11' || !existsSync(tokenFile);
  const timeoutMs = picking
    ? (deps.pickTimeoutMs ?? PICK_TIMEOUT_MS)
    : (deps.knownWindowTimeoutMs ?? KNOWN_WINDOW_TIMEOUT_MS);

  let proc: HelperProcess;
  try {
    proc = (deps.spawnHelper ?? spawnCaptureHelper)([
      helper,
      '--backend',
      backend,
      '--token-file',
      tokenFile,
      '--source',
      'window',
      '--codec',
      'jpeg',
      '--jpeg-fps',
      '4',
      '--jpeg-width',
      String(SHOT_WIDTH),
      '--quality',
      String(SHOT_QUALITY),
    ]);
  } catch (error) {
    return errAsync({
      code: 'action-failed',
      message: `python3 could not start: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  return ResultAsync.fromSafePromise(takeFrame(proc, timeoutMs)).andThen(
    ({ frame, reason, timedOut }) => {
      if (!frame) {
        if (timedOut) {
          return errAsync<WindowShot, DesktopToolError>({
            code: 'action-timeout',
            message: picking
              ? `Nobody picked the ${request.app} window in the desktop's dialog. Ask the user to pick it, then try again.`
              : `The ${request.app} window sent no picture in time.`,
          });
        }
        return errAsync<WindowShot, DesktopToolError>({
          code: reason?.includes('refused') ? 'perm-denied' : 'action-failed',
          message: `The ${request.app} window could not be captured: ${reason ?? 'the capture stopped'}.`,
        });
      }
      return Result.fromThrowable(
        () => writeFileSync(request.outPath, frame.payload),
        (cause): DesktopToolError => ({
          code: 'action-failed',
          message: `The capture was not saved: ${String(cause)}`,
        }),
      )().map(() => ({
        path: request.outPath,
        width: frame.width,
        height: frame.height,
        data: frame.payload,
        picked: picking,
      }));
    },
  );
}
