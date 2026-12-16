/**
 * The main window does not stay blank: a main-frame navigation parks the
 * embedded tabs (a shown tab's native view covered the whole window once the
 * page that placed it went away), a failed load of another origin or a dead
 * renderer loads funny again, a bounded number of times.
 */
import { describe, expect, test, vi } from 'bun:test';

import {
  MainWindowRecovery,
  RecoveryBudget,
  recoveryUrlFor,
  shouldRecoverFailedLoad,
} from '../window-recovery.js';

const ORIGIN = 'https://localhost:5173';

function recovery(budget = new RecoveryBudget()) {
  const load = vi.fn(async (_url: string) => {});
  const parkEmbeddedTabs = vi.fn();
  const log = vi.fn();
  const r = new MainWindowRecovery({
    getAllowedOrigin: () => ORIGIN,
    currentUrl: () => `${ORIGIN}/factory`,
    load,
    parkEmbeddedTabs,
    log,
    budget,
  });
  return { r, load, parkEmbeddedTabs, log };
}

describe('recoveryUrlFor', () => {
  test('keeps the page on the same host, on funny origin', () => {
    expect(recoveryUrlFor('http://localhost:5173/factory?x=1', ORIGIN)).toBe(
      'https://localhost:5173/factory?x=1',
    );
  });

  test('goes to funny root for another host', () => {
    expect(recoveryUrlFor('http://example.test/a', ORIGIN)).toBe(ORIGIN);
  });
});

describe('shouldRecoverFailedLoad', () => {
  test('another origin, yes; funny own origin or a replaced load, no', () => {
    expect(shouldRecoverFailedLoad(-324, 'http://localhost:5173/factory', ORIGIN)).toBe(true);
    expect(shouldRecoverFailedLoad(-102, `${ORIGIN}/`, ORIGIN)).toBe(false);
    expect(shouldRecoverFailedLoad(-3, 'http://localhost:5189/', ORIGIN)).toBe(false);
  });
});

describe('MainWindowRecovery', () => {
  test('a main-frame navigation parks the embedded tabs and is logged', () => {
    const { r, parkEmbeddedTabs, log } = recovery();
    r.navigationStarted(`${ORIGIN}/`, true, false);
    expect(parkEmbeddedTabs).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain(`navigating to ${ORIGIN}/`);
  });

  test('an in-page route change or a frame navigation parks nothing', () => {
    const { r, parkEmbeddedTabs } = recovery();
    r.navigationStarted('x', true, true);
    r.navigationStarted('x', false, false);
    expect(parkEmbeddedTabs).not.toHaveBeenCalled();
  });

  test('regression: a failed load of another origin brings funny back', () => {
    const { r, load } = recovery();
    r.loadFailed(-324, 'ERR_EMPTY_RESPONSE', 'http://localhost:5173/factory', true);
    expect(load).toHaveBeenCalledWith('https://localhost:5173/factory');
  });

  test('a failed frame load is left alone', () => {
    const { r, load } = recovery();
    r.loadFailed(-324, 'ERR_EMPTY_RESPONSE', 'http://x.test/', false);
    expect(load).not.toHaveBeenCalled();
  });

  test('a dead renderer parks the tabs and loads the page again', () => {
    const { r, load, parkEmbeddedTabs } = recovery();
    r.rendererGone('oom', 9);
    expect(parkEmbeddedTabs).toHaveBeenCalled();
    expect(load).toHaveBeenCalledWith(`${ORIGIN}/factory`);
  });

  test('recoveries stop after the budget, so a broken origin cannot loop', () => {
    const { r, load, log } = recovery(new RecoveryBudget(2, 60_000));
    for (let i = 0; i < 3; i++) r.rendererGone('crashed', 1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.at(-1)![0]).toContain('not reloading again');
  });
});

describe('RecoveryBudget', () => {
  test('frees a slot once the window passed', () => {
    const budget = new RecoveryBudget(1, 1_000);
    expect(budget.take(0)).toBe(true);
    expect(budget.take(500)).toBe(false);
    expect(budget.take(1_501)).toBe(true);
  });
});
