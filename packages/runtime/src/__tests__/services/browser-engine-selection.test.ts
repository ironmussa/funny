/**
 * `FUNNY_BROWSER_ENGINE` (openspec `agent-browser-engine`, 2.4): each value
 * selects its engine and an unknown value is an error at the runner's start.
 * The session manager's refusal is in browser-session-manager.test.ts.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import {
  browserEngineKind,
  parseBrowserEngine,
  resetBrowserEngine,
  selectBrowserEngine,
} from '../../services/browser-engine/engine.js';

afterEach(() => resetBrowserEngine());

describe('parseBrowserEngine', () => {
  test('unset or empty is playwright', () => {
    expect(parseBrowserEngine({})._unsafeUnwrap()).toBe('playwright');
    expect(parseBrowserEngine({ FUNNY_BROWSER_ENGINE: ' ' })._unsafeUnwrap()).toBe('playwright');
  });

  test('each known value selects its engine', () => {
    expect(parseBrowserEngine({ FUNNY_BROWSER_ENGINE: 'playwright' })._unsafeUnwrap()).toBe(
      'playwright',
    );
    expect(parseBrowserEngine({ FUNNY_BROWSER_ENGINE: 'agent-browser' })._unsafeUnwrap()).toBe(
      'agent-browser',
    );
  });

  test('an unknown value is an error that names the accepted values', () => {
    const error = parseBrowserEngine({ FUNNY_BROWSER_ENGINE: 'chrome' })._unsafeUnwrapErr();
    expect(error).toContain('FUNNY_BROWSER_ENGINE="chrome"');
    expect(error).toContain('playwright, agent-browser');
  });
});

describe('selectBrowserEngine', () => {
  test('keeps the selection for the rest of the process', () => {
    selectBrowserEngine({ FUNNY_BROWSER_ENGINE: 'agent-browser' });
    expect(browserEngineKind()).toBe('agent-browser');
  });

  test('an unknown value selects nothing', () => {
    expect(selectBrowserEngine({ FUNNY_BROWSER_ENGINE: 'nope' }).isErr()).toBe(true);
    expect(browserEngineKind()).toBe('playwright');
  });
});
