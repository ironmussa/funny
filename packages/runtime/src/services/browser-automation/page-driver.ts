/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What the `browser_*` tools do to a page, once per engine (openspec
 * `agent-browser-engine`, task group 5): the Playwright engine drives the
 * session's Playwright page and `aria-ref` locators; the agent-browser engine
 * runs the session daemon's commands with `@eN` refs. The tools keep their
 * checks (control, dialogs, stale refs against funny's own generations, D6)
 * and their messages above this seam; only the page operations differ.
 */

import type { EvaluatedValue } from '@funny/core/chrome';
import type { Frame, Locator, Page } from 'playwright';
import { z } from 'zod';

import { agentBrowserOptions } from '../browser-engine/agent-browser-engine.js';
import { boxDataSchema, snapshotDataSchema } from '../browser-engine/agent-browser-schemas.js';
import { runAgentBrowser } from '../browser-engine/agent-browser.js';
import { chromeOf, type BrowserSession } from '../browser-session/session-record.js';

export interface Point {
  x: number;
  y: number;
}

/** The page operations the browser tools use. Refs are funny's `eN`. */
export interface PageDriver {
  url(): Promise<string>;
  title(): Promise<string>;
  /** Wait (bounded, never failing) for a page that replaced `previousUrl` to load. */
  settleAfterOpen(previousUrl: string, timeoutMs: number): Promise<void>;
  goto(url: string, timeoutMs: number): Promise<void>;
  history(action: 'back' | 'forward' | 'reload', timeoutMs: number): Promise<void>;
  /** The accessibility snapshot with `[ref=eN]` markers. */
  snapshot(timeoutMs: number): Promise<string>;
  /** A JPEG of the viewport, base64. */
  screenshot(timeoutMs: number): Promise<string>;
  /** Scroll the element into view and give its centre (null when it has no box). */
  centerOf(ref: string, timeoutMs: number): Promise<Point | null>;
  click(ref: string, clickCount: 1 | 2, timeoutMs: number): Promise<void>;
  clickAt(point: Point, clickCount: 1 | 2): Promise<void>;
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
  colorScheme(scheme: 'light' | 'dark'): Promise<void>;
}

/** The driver of the session's engine. */
export function pageDriverFor(s: BrowserSession): PageDriver {
  return s.backend.kind === 'playwright'
    ? new PlaywrightDriver(s.backend.tab.page)
    : new AgentBrowserDriver(s);
}

// ── Playwright ─────────────────────────────────────────────────────────────

class PlaywrightDriver implements PageDriver {
  constructor(private readonly page: Page) {}

  private at(ref: string): Locator {
    return this.page.locator(`aria-ref=${ref}`);
  }

  async url() {
    return this.page.url();
  }

  title() {
    return this.page.title();
  }

  async settleAfterOpen(previousUrl: string, timeout: number) {
    if (this.page.url() === previousUrl) {
      await this.page.waitForURL((url) => url.href !== previousUrl, {
        waitUntil: 'commit',
        timeout,
      });
    }
    await this.page.waitForLoadState('domcontentloaded', { timeout });
  }

  async goto(url: string, timeout: number) {
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  }

  async history(action: 'back' | 'forward' | 'reload', timeout: number) {
    const options = { waitUntil: 'domcontentloaded' as const, timeout };
    if (action === 'back') await this.page.goBack(options);
    else if (action === 'forward') await this.page.goForward(options);
    else await this.page.reload(options);
  }

  snapshot(timeout: number) {
    return this.page.ariaSnapshot({ mode: 'ai', timeout });
  }

  async screenshot(timeout: number) {
    const shot = await this.page.screenshot({ type: 'jpeg', quality: 70, timeout });
    return shot.toString('base64');
  }

  async centerOf(ref: string, timeout: number) {
    const target = this.at(ref);
    await target.scrollIntoViewIfNeeded({ timeout });
    const box = await target.boundingBox({ timeout });
    return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  }

  async click(ref: string, clickCount: 1 | 2, timeout: number) {
    const target = this.at(ref);
    await (clickCount === 2 ? target.dblclick({ timeout }) : target.click({ timeout }));
  }

  async clickAt(point: Point, clickCount: 1 | 2) {
    await this.page.mouse.click(point.x, point.y, { clickCount });
  }

  async hover(ref: string, timeout: number) {
    await this.at(ref).hover({ timeout });
  }

  async moveTo(point: Point, steps?: number) {
    await this.page.mouse.move(point.x, point.y, steps ? { steps } : undefined);
  }

  async typeInto(ref: string, text: string, timeout: number) {
    await this.at(ref).pressSequentially(text, { timeout });
  }

  async typeText(text: string) {
    await this.page.keyboard.type(text);
  }

  async fill(ref: string, text: string, timeout: number) {
    await this.at(ref).fill(text, { timeout });
  }

  select(ref: string, values: string[], timeout: number) {
    return this.at(ref).selectOption(values, { timeout });
  }

  async press(ref: string | null, key: string, timeout: number) {
    if (ref) await this.at(ref).press(key, { timeout });
    else await this.page.keyboard.press(key);
  }

  async wheel(deltaX: number, deltaY: number) {
    await this.page.mouse.wheel(deltaX, deltaY);
  }

  async mouseDown() {
    await this.page.mouse.down();
  }

  async mouseUp() {
    await this.page.mouse.up();
  }

  async dragTo(ref: string, toRef: string, timeout: number) {
    await this.at(ref).dragTo(this.at(toRef), { timeout });
  }

  async setFiles(ref: string, files: string[], timeout: number) {
    await this.at(ref).setInputFiles(files, { timeout });
  }

  async trackNavigation(fn: () => Promise<void>) {
    let navigated = false;
    const onNav = (frame: Frame) => {
      if (!frame.parentFrame()) navigated = true;
    };
    this.page.on('framenavigated', onNav);
    try {
      await fn();
      // Give a click-triggered navigation a moment to start.
      await this.page.waitForLoadState('domcontentloaded', { timeout: 1_000 }).catch(() => {});
    } finally {
      this.page.off('framenavigated', onNav);
    }
    return navigated;
  }

  evaluate(expression: string) {
    // A string is evaluated as an expression through CDP (not page `eval`,
    // which a strict CSP would block); a returned promise is awaited.
    return this.page.evaluate<EvaluatedValue>(expression);
  }

  wait(ms: number) {
    return this.page.waitForTimeout(ms);
  }

  async waitForText(text: string, state: 'visible' | 'hidden', timeout: number) {
    await this.page.getByText(text).first().waitFor({ state, timeout });
  }

  async waitForUrl(substring: string, timeout: number) {
    await this.page.waitForURL((u) => u.toString().includes(substring), { timeout });
  }

  async waitForRef(ref: string, timeout: number) {
    await this.at(ref).waitFor({ state: 'visible', timeout });
  }

  async colorScheme(scheme: 'light' | 'dark') {
    await this.page.emulateMedia({ colorScheme: scheme });
  }
}

// ── agent-browser ──────────────────────────────────────────────────────────

const WAIT_POLL_MS = 250;

const evalDataSchema = z.object({
  /** The page's value as JSON (`undefined` and unserializable numbers come as `unserializable`). */
  result: z.json().nullish(),
  unserializable: z.string().optional(),
});

/** Runs the session daemon's commands; errors throw with the tools' codes in the message. */
class AgentBrowserDriver implements PageDriver {
  constructor(private readonly s: BrowserSession) {}

  private async cmd<S extends z.ZodType>(
    args: string[],
    schema: S,
    timeoutMs?: number,
  ): Promise<z.output<S>> {
    const result = await runAgentBrowser(args, schema, {
      ...agentBrowserOptions(this.s),
      timeoutMs: timeoutMs === undefined ? undefined : timeoutMs + 5_000,
    });
    if (result.isErr()) {
      const { code, message } = result.error;
      throw new Error(message.startsWith(code) ? message : `${code}: ${message}`);
    }
    return result.value;
  }

  private async run(args: string[], timeoutMs?: number): Promise<void> {
    await this.cmd(args, z.unknown(), timeoutMs);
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

  async goto(url: string, timeoutMs: number) {
    await this.run(['open', url], timeoutMs);
  }

  async history(action: 'back' | 'forward' | 'reload', timeoutMs: number) {
    await this.run([action], timeoutMs);
  }

  async snapshot(timeoutMs: number) {
    const { snapshot } = await this.cmd(['snapshot'], snapshotDataSchema, timeoutMs);
    return snapshot;
  }

  async screenshot() {
    return chromeOf(this.s).screenshot('jpeg', 70);
  }

  async centerOf(ref: string, timeoutMs: number) {
    await this.run(['scrollintoview', `@${ref}`], timeoutMs);
    const box = await this.cmd(['get', 'box', `@${ref}`], boxDataSchema, timeoutMs);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  async click(ref: string, clickCount: 1 | 2, timeoutMs: number) {
    await this.run([clickCount === 2 ? 'dblclick' : 'click', `@${ref}`], timeoutMs);
  }

  async clickAt(point: Point, clickCount: 1 | 2) {
    await this.moveTo(point);
    for (let i = 0; i < clickCount; i++) {
      await this.mouseDown();
      await this.mouseUp();
    }
  }

  async hover(ref: string, timeoutMs: number) {
    await this.run(['hover', `@${ref}`], timeoutMs);
  }

  async moveTo(point: Point, steps?: number) {
    const args = ['mouse', 'move', String(point.x), String(point.y)];
    if (steps) args.push('--steps', String(steps));
    await this.run(args);
  }

  async typeInto(ref: string, text: string, timeoutMs: number) {
    await this.run(['type', `@${ref}`, '--', text], timeoutMs);
  }

  async typeText(text: string) {
    await this.run(['keyboard', 'type', '--', text]);
  }

  async fill(ref: string, text: string, timeoutMs: number) {
    await this.run(['fill', `@${ref}`, '--', text], timeoutMs);
  }

  async select(ref: string, values: string[], timeoutMs: number) {
    await this.run(['select', `@${ref}`, '--', ...values], timeoutMs);
    return values;
  }

  async press(ref: string | null, key: string, timeoutMs: number) {
    if (ref) await this.run(['focus', `@${ref}`], timeoutMs);
    await this.run(['press', '--', key], timeoutMs);
  }

  async wheel(deltaX: number, deltaY: number) {
    await this.run(['mouse', 'wheel', String(deltaY), String(deltaX)]);
  }

  async mouseDown() {
    await this.run(['mouse', 'down']);
  }

  async mouseUp() {
    await this.run(['mouse', 'up']);
  }

  async dragTo(ref: string, toRef: string, timeoutMs: number) {
    await this.run(['drag', `@${ref}`, `@${toRef}`], timeoutMs);
  }

  async setFiles(ref: string, files: string[], timeoutMs: number) {
    // `upload` takes a leading `--` before all its operands (0.45.1).
    await this.run(['upload', '--', `@${ref}`, ...files], timeoutMs);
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

  async colorScheme(scheme: 'light' | 'dark') {
    await this.run(['set', 'media', scheme]);
  }
}
