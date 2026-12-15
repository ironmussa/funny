/**
 * How a run waiting on its member's account usage limit reads (openspec
 * factory-account-limit-pause, D5): from the reason the server decoded, on the
 * run card (in flight: a wait in its step, not a failure) and in its detail;
 * and a queued run's wait reason.
 */
import { describe, expect, test } from 'bun:test';

import {
  decodeFactoryRunReason,
  encodeFactoryRunReason,
} from '@funny/shared/contracts/factory-run-vocabulary';
import i18next from 'i18next';

import { buildFactoryRun } from '@/data/factory/testing';
import {
  factoryRunReasonDetail,
  factoryRunReasonText,
  factoryWaitReasonText,
  isFactoryRunWaitingForRunner,
  isFactoryRunWaitingInStep,
} from '@/lib/factory-run-labels';

const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', resources: {}, initAsync: false });
const t = i18n.t.bind(i18n);

const RESET = '2026-12-15T19:40:00.000Z';
const TIME = new Date(RESET).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** The reason as the server sends it: decoded from what the run stores. */
const stored = (resetsAt: string | null) =>
  decodeFactoryRunReason(encodeFactoryRunReason({ kind: 'account-limit', resetsAt }));

describe('a run waiting on the account usage limit', () => {
  test('in flight, it waits in its step: not a failure, not the runner', () => {
    const run = buildFactoryRun({ state: 'working', reason: stored(RESET) });
    expect(isFactoryRunWaitingInStep(run)).toBe(true);
    expect(isFactoryRunWaitingForRunner(run)).toBe(false);
    expect(isFactoryRunWaitingInStep({ ...run, state: 'failed' })).toBe(false);
  });

  test('its card says until when, or that the reset time is unknown', () => {
    expect(factoryRunReasonText(t, stored(RESET)!)).toBe(`Account usage limit until ${TIME}`);
    expect(factoryRunReasonText(t, stored(null)!)).toBe('Account usage limit, reset time unknown');
  });

  test('its detail explains that the run keeps its step and work', () => {
    const detail = factoryRunReasonDetail(t, { reason: stored(RESET), risk: null });
    expect(detail).toContain('usage limit');
    expect(detail).toContain('Resume now');
  });

  test('a queued run says it waits for the limit', () => {
    expect(factoryWaitReasonText(t, { kind: 'account-limit', blockers: [], detail: RESET })).toBe(
      `Account usage limit until ${TIME}`,
    );
  });
});
