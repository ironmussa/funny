/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What the `browser_*` tools do to a page (openspec `agent-browser-engine`):
 * the session daemon's agent-browser commands with `@eN` refs. The tools keep
 * their checks (control, dialogs, stale refs against funny's own generations,
 * D6) and their messages above this seam.
 */

import { mkdir, readFile, rm } from 'fs/promises';
import { join } from 'path';

import type { EvaluatedValue } from '@funny/core/chrome';
import { z } from 'zod';

import { agentBrowserOptions, baselineDir } from '../browser-engine/agent-browser-engine.js';
import {
  annotatedScreenshotSchema,
  boxDataSchema,
  deltaSnapshotDataSchema,
  fullSnapshotDataSchema,
  observedActionSchema,
  type ActionObservation,
  type DeltaSnapshot,
  type FullSnapshot,
} from '../browser-engine/agent-browser-schemas.js';
import { runAgentBrowser } from '../browser-engine/agent-browser.js';
import { chromeOf, type BrowserSession } from '../browser-session/session-record.js';

export interface Point {
  x: number;
  y: number;
}

export const CLICK_MODIFIERS = ['alt', 'control', 'meta', 'shift'] as const;

export type ClickModifier = (typeof CLICK_MODIFIERS)[number];

/** The key each modifier holds down for a click at coordinates. */
const MODIFIER_KEYS: Record<ClickModifier, string> = {
  alt: 'Alt',
  control: 'Control',
  meta: 'Meta',
  shift: 'Shift',
};

export interface ClickOptions {
  count: 1 | 2;
  button: 'left' | 'right';
  modifiers: ClickModifier[];
}

/** Which part of the page a snapshot shows. */
export interface SnapshotScope {
  /** Only the elements with a ref (controls and headings). */
  interactive?: boolean;
  /** Drop empty structural elements. */
  compact?: boolean;
  /** Only the elements under this CSS selector. */
  selector?: string;
}

/** A viewport JPEG (base64) with each element's ref number drawn on it. */
export interface AnnotatedScreenshot {
  data: string;
  /** The refs of the labelled elements, `eN` (also those outside the viewport). */
  refs: string[];
}

/** The page operations the browser tools use. Refs are funny's `eN`. */
export interface PageDriver {
  url(): Promise<string>;
  title(): Promise<string>;
  /** Wait (bounded, never failing) for a page that replaced `previousUrl` to load. */
  settleAfterOpen(previousUrl: string, timeoutMs: number): Promise<void>;
  goto(url: string, timeoutMs: number): Promise<void>;
  history(action: 'back' | 'forward' | 'reload', timeoutMs: number): Promise<void>;
  /** Wait (bounded, never failing) for the page to have its document. */
  waitForDocument(timeoutMs: number): Promise<void>;
  /** The accessibility snapshot with `[ref=eN]` markers; what changes later is told against it. */
  snapshot(scope: SnapshotScope, timeoutMs: number): Promise<FullSnapshot>;
  /** What changed since the last snapshot of that scope (the whole tree when that is shorter). */
  snapshotChanges(scope: SnapshotScope, timeoutMs: number): Promise<DeltaSnapshot>;
  /**
   * What the last action saw happen, on a driver that observes. Null when the
   * action's last command reports nothing (a mouse press at coordinates).
   */
  lastObservation(): ActionObservation | null;
  /** A JPEG of the viewport, base64. */
  screenshot(timeoutMs: number): Promise<string>;
  annotatedScreenshot(timeoutMs: number): Promise<AnnotatedScreenshot>;
  /** Scroll the element into view and give its centre (null when it has no box). */
  centerOf(ref: string, timeoutMs: number): Promise<Point | null>;
  click(ref: string, options: ClickOptions, timeoutMs: number): Promise<void>;
  clickAt(point: Point, options: ClickOptions): Promise<void>;
  hover(ref: string, timeoutMs: number): Promise<void>;
  moveTo(point: Point, steps?: number): Promise<void>;
  typeInto(ref: string, text: string, timeoutMs: number): Promise<void>;
  typeText(text: string): Promise<void>;
  fill(ref: string, text: string, timeoutMs: number): Promise<void>;
  /** Select options by value or label; the values that ended up selected. */
  select(ref: string, values: string[], timeoutMs: number): Promise<string[]>;
  press(ref: string | null, key: string, timeoutMs: number): Promise<void>;
  wheel(deltaX: number, deltaY: number): Promise<void>;
  mouseDown(): Promise<void>;
  mouseUp(): Promise<void>;
  dragTo(ref: string, toRef: string, timeoutMs: number): Promise<void>;
  setFiles(ref: string, files: string[], timeoutMs: number): Promise<void>;
  /** Run `fn` and report whether the main frame navigated meanwhile. */
  trackNavigation(fn: () => Promise<void>): Promise<boolean>;
  /** Evaluate an expression (a returned promise is awaited); throws the page's error. */
  evaluate(expression: string): Promise<EvaluatedValue>;
  wait(ms: number): Promise<void>;
  waitForText(text: string, state: 'visible' | 'hidden', timeoutMs: number): Promise<void>;
  waitForUrl(substring: string, timeoutMs: number): Promise<void>;
  waitForRef(ref: string, timeoutMs: number): Promise<void>;
  /** Wait until the page has loaded and no request was in flight for a moment. */
  waitForNetworkIdle(timeoutMs: number): Promise<void>;
  colorScheme(scheme: 'light' | 'dark'): Promise<void>;
}

/** The driver of the session's engine; with `observe`, its actions also report what changed. */
export function pageDriverFor(s: BrowserSession, options?: { observe: boolean }): PageDriver {
  return new AgentBrowserDriver(s, options?.observe ?? false);
}

function scopeFlags(scope: SnapshotScope): string[] {
  const flags: string[] = [];
  if (scope.interactive) flags.push('--interactive');
  if (scope.compact) flags.push('--compact');
  if (scope.selector) flags.push('--selector', scope.selector);
  return flags;
}

// ── agent-browser ──────────────────────────────────────────────────────────

const WAIT_POLL_MS = 250;
/** How long the network must be quiet to count as idle. */
const NETWORK_IDLE_MS = 500;

const evalDataSchema = z.object({
  /** The page's value as JSON (`undefined` and unserializable numbers come as `unserializable`). */
  result: z.json().nullish(),
  unserializable: z.string().optional(),
});

/** Runs the session daemon's commands; errors throw with the tools' codes in the message. */
interface CommandOptions {
  extraFlags?: string[];
  /** The command holds text typed into the page: keep it off the command line. */
  privateArgs?: boolean;
}

class AgentBrowserDriver implements PageDriver {
  private observation: ActionObservation | null = null;

  constructor(
    private readonly s: BrowserSession,
    private readonly observes: boolean,
  ) {}

  private async cmd<S extends z.ZodType>(
    args: string[],
    schema: S,
    timeoutMs?: number,
    { extraFlags = [], privateArgs = false }: CommandOptions = {},
  ): Promise<z.output<S>> {
    const options = agentBrowserOptions(this.s);
    const result = await runAgentBrowser(args, schema, {
      ...options,
      flags: [...(options.flags ?? []), ...extraFlags],
      privateArgs,
      timeoutMs: timeoutMs === undefined ? undefined : timeoutMs + 5_000,
    });
    if (result.isErr()) {
      const { code, message } = result.error;
      throw new Error(message.startsWith(code) ? message : `${code}: ${message}`);
    }
    return result.value;
  }

  private async run(args: string[], timeoutMs?: number, privateArgs = false): Promise<void> {
    await this.cmd(args, z.unknown(), timeoutMs, { privateArgs });
  }

  /** Run the command that does the action, and keep what it saw when this driver observes. */
  private async act(args: string[], timeoutMs?: number, privateArgs = false): Promise<void> {
    this.observation = null;
    if (!this.observes) return this.run(args, timeoutMs, privateArgs);
    const data = await this.cmd(args, observedActionSchema, timeoutMs, {
      extraFlags: ['--observe'],
      privateArgs,
    });
    this.observation = data.observation ?? null;
  }

  /** Like `act`, for what is typed or chosen in a page: it may be a password. */
  private actPrivately(args: string[], timeoutMs?: number): Promise<void> {
    return this.act(args, timeoutMs, true);
  }

  lastObservation() {
    return this.observation;
  }

  async url() {
    // Kept current by the panel's CDP client (`mainFrameNavigated`).
    return this.s.url;
  }

  async title() {
    const { title } = await this.cmd(['get', 'title'], z.object({ title: z.string() }));
    return title;
  }

  async settleAfterOpen(previousUrl: string, timeoutMs: number) {
    const ready = `document.readyState !== 'loading'`;
    await this.until(
      async () => this.s.url !== previousUrl && (await this.evaluate(ready)) === true,
      timeoutMs,
      'The page to load',
    );
  }

  async waitForDocument(timeoutMs: number) {
    const ready = `document.readyState !== 'loading'`;
    await this.until(
      async () => (await this.evaluate(ready)) === true,
      timeoutMs,
      'The page to load',
    ).catch(() => {});
  }

  async goto(url: string, timeoutMs: number) {
    await this.run(['open', url], timeoutMs);
  }

  async history(action: 'back' | 'forward' | 'reload', timeoutMs: number) {
    await this.run([action], timeoutMs);
  }

  async snapshot(scope: SnapshotScope, timeoutMs: number) {
    // `--delta --full` makes it the base of the changes the next actions report.
    const args = ['snapshot', '--delta', '--full', ...scopeFlags(scope)];
    const { snapshot } = await this.cmd(args, fullSnapshotDataSchema, timeoutMs);
    return snapshot;
  }

  async snapshotChanges(scope: SnapshotScope, timeoutMs: number) {
    const args = ['snapshot', '--delta', ...scopeFlags(scope)];
    const { snapshot } = await this.cmd(args, deltaSnapshotDataSchema, timeoutMs);
    return snapshot;
  }

  async screenshot() {
    return chromeOf(this.s).screenshot('jpeg', 70);
  }

  async annotatedScreenshot(timeoutMs: number) {
    // The daemon only writes screenshots to files; this one is read back and removed.
    const dir = baselineDir(this.s.backend.session);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `annotated-${crypto.randomUUID()}.jpg`);
    const format = ['--screenshot-format', 'jpeg', '--screenshot-quality', '70'];
    try {
      const { annotations } = await this.cmd(
        ['screenshot', '--annotate', ...format, file],
        annotatedScreenshotSchema,
        timeoutMs,
      );
      const image = await readFile(file);
      return { data: image.toString('base64'), refs: annotations.map((a) => a.ref) };
    } finally {
      await rm(file, { force: true });
    }
  }

  async centerOf(ref: string, timeoutMs: number) {
    await this.run(['scrollintoview', `@${ref}`], timeoutMs);
    const box = await this.cmd(['get', 'box', `@${ref}`], boxDataSchema, timeoutMs);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  async click(ref: string, { count, button, modifiers }: ClickOptions, timeoutMs: number) {
    const args = [count === 2 ? 'dblclick' : 'click', `@${ref}`];
    if (button !== 'left') args.push('--button', button);
    if (modifiers.length > 0) args.push('--modifiers', modifiers.join(','));
    await this.act(args, timeoutMs);
  }

  async clickAt(point: Point, { count, button, modifiers }: ClickOptions) {
    await this.moveTo(point);
    const keys = modifiers.map((m) => MODIFIER_KEYS[m]);
    try {
      for (const key of keys) await this.run(['keydown', key]);
      for (let i = 0; i < count; i++) {
        await this.run(['mouse', 'down', button]);
        await this.run(['mouse', 'up', button]);
      }
    } finally {
      // Every key is let go, also after a failure: one left down would change the next click.
      for (const key of keys) await this.run(['keyup', key]).catch(() => {});
    }
  }

  async hover(ref: string, timeoutMs: number) {
    await this.act(['hover', `@${ref}`], timeoutMs);
  }

  async moveTo(point: Point, steps?: number) {
    const args = ['mouse', 'move', String(point.x), String(point.y)];
    if (steps) args.push('--steps', String(steps));
    await this.run(args);
  }

  async typeInto(ref: string, text: string, timeoutMs: number) {
    await this.actPrivately(['type', `@${ref}`, '--', text], timeoutMs);
  }

  async typeText(text: string) {
    await this.actPrivately(['keyboard', 'type', '--', text]);
  }

  async fill(ref: string, text: string, timeoutMs: number) {
    await this.actPrivately(['fill', `@${ref}`, '--', text], timeoutMs);
  }

  async select(ref: string, values: string[], timeoutMs: number) {
    await this.actPrivately(['select', `@${ref}`, '--', ...values], timeoutMs);
    return values;
  }

  async press(ref: string | null, key: string, timeoutMs: number) {
    if (ref) await this.run(['focus', `@${ref}`], timeoutMs);
    await this.actPrivately(['press', '--', key], timeoutMs);
  }

  async wheel(deltaX: number, deltaY: number) {
    await this.act(['mouse', 'wheel', String(deltaY), String(deltaX)]);
  }

  async mouseDown() {
    await this.run(['mouse', 'down']);
  }

  async mouseUp() {
    await this.run(['mouse', 'up']);
  }

  async dragTo(ref: string, toRef: string, timeoutMs: number) {
    await this.act(['drag', `@${ref}`, `@${toRef}`], timeoutMs);
  }

  async setFiles(ref: string, files: string[], timeoutMs: number) {
    // `upload` takes a leading `--` before all its operands (0.45.1).
    await this.act(['upload', '--', `@${ref}`, ...files], timeoutMs);
  }

  async trackNavigation(fn: () => Promise<void>) {
    const cs = chromeOf(this.s);
    let navigated = false;
    const onNav = () => {
      navigated = true;
    };
    cs.on('mainFrameNavigated', onNav);
    try {
      await fn();
      // Give a click-triggered navigation a moment to start.
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      cs.off('mainFrameNavigated', onNav);
    }
    return navigated;
  }

  async evaluate(expression: string): Promise<EvaluatedValue> {
    const encoded = Buffer.from(expression, 'utf8').toString('base64');
    const data = await this.cmd(['eval', '-b', encoded], evalDataSchema);
    if (data.unserializable === 'undefined') return undefined;
    return data.result ?? null;
  }

  async wait(ms: number) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Poll `check` until it holds or `timeoutMs` passes. funny waits on its own
   * side: agent-browser's action timeout is a daemon setting that a command
   * cannot change for itself alone (0.45.1: it sticks for the next commands).
   */
  private async until(check: () => Promise<boolean>, timeoutMs: number, what: string) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await check().catch(() => false)) return;
      if (Date.now() >= deadline) {
        throw new Error(`action-timeout: ${what} did not happen within ${timeoutMs} ms.`);
      }
      await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
    }
  }

  async waitForText(text: string, state: 'visible' | 'hidden', timeoutMs: number) {
    const has = `document.body ? document.body.innerText.includes(${JSON.stringify(text)}) : false`;
    await this.until(
      async () => (await this.evaluate(has)) === (state === 'visible'),
      timeoutMs,
      state === 'visible' ? `Text "${text}" to appear` : `Text "${text}" to go away`,
    );
  }

  async waitForUrl(substring: string, timeoutMs: number) {
    await this.until(async () => this.s.url.includes(substring), timeoutMs, `URL "${substring}"`);
  }

  async waitForRef(ref: string, timeoutMs: number) {
    const visible = z.object({ visible: z.boolean() });
    await this.until(
      async () => (await this.cmd(['is', 'visible', `@${ref}`], visible)).visible,
      timeoutMs,
      `Ref ${ref} to be visible`,
    );
  }

  /**
   * From the panel's CDP client, which follows the tab since it attached.
   * agent-browser's `wait --load networkidle` counts only requests that start
   * after the command (0.45.1), so it calls a page still loading data idle.
   * Requests older than the client's attach (after a reconnect or a tab
   * switch) are not seen: CDP does not replay them.
   */
  async waitForNetworkIdle(timeoutMs: number) {
    const quiet = () => chromeOf(this.s).networkQuietMs() >= NETWORK_IDLE_MS;
    await this.until(
      // Read again after the evaluation: a request may have started meanwhile.
      async () =>
        quiet() && (await this.evaluate(`document.readyState === 'complete'`)) === true && quiet(),
      timeoutMs,
      'The network to go idle',
    );
  }

  async colorScheme(scheme: 'light' | 'dark') {
    await this.run(['set', 'media', scheme]);
  }
}
