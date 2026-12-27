/**
 * The factory board's notice while the account's 5-hour usage is at the
 * factory's threshold (issue #799): why nothing new starts and until when,
 * apart from the pause of a limit that was reached and from a factory that
 * cannot run.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { USAGE_HOLD_REASON } from '@funny/shared/contracts/factory';
import { render, screen } from '@testing-library/react';

import { FactoryIncidentBanners } from '@/components/factory-board/FactoryHealthHeader';
import { createDataLayer } from '@/data/data-layer';
import { seedFactorySettings } from '@/data/factory/testing';
import { replaceDataLayer } from '@/data/runtime';

const RESET = '2026-12-27T19:40:00.000Z';
const HOLD = { utilization: 93.4, threshold: 90, resetsAt: RESET };
const USAGE = 'factory-view-account-usage-p1';
const BLOCKED = 'factory-view-blocked-p1';

type Settings = Parameters<typeof seedFactorySettings>[1];

/** The board of a running factory with `over`. */
function show(over: Partial<NonNullable<Settings>>) {
  // SAFETY: the banners read only the fields given here.
  seedFactorySettings('p1', {
    projectId: 'p1',
    enabled: true,
    blockedReason: null,
    ...over,
  } as Settings);
  render(<FactoryIncidentBanners runs={[]} projectId="p1" />);
}

beforeEach(() => {
  replaceDataLayer(createDataLayer({ userId: 'u1' }));
});
afterEach(() => {
  replaceDataLayer(createDataLayer({ userId: 'u1' }));
});

describe('the notice of the usage hold', () => {
  test('says the usage, the threshold and until when, not that a limit was reached', () => {
    show({ usageHold: HOLD, blockedReason: `${USAGE_HOLD_REASON} is at 93 %.` });
    const notice = screen.getByTestId(USAGE);
    const time = new Date(RESET).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(notice).toHaveTextContent(`until ${time}`);
    expect(notice).toHaveTextContent('93%');
    expect(notice).toHaveTextContent('90%');
    expect(notice.textContent).not.toMatch(/limit|reached|cut/i);
    expect(screen.queryByTestId(BLOCKED)).toBeNull();
  });

  test('says when the reset time is unknown', () => {
    show({ usageHold: { ...HOLD, resetsAt: null } });
    expect(screen.getByTestId(USAGE)).toHaveTextContent('reset time unknown');
  });

  test('another problem of the factory shows beside it', () => {
    show({ usageHold: HOLD, blockedReason: 'The runner is offline' });
    expect(screen.getByTestId(BLOCKED)).toHaveTextContent('The runner is offline');
    expect(screen.getByTestId(USAGE)).toBeInTheDocument();
  });

  test('a reason the watcher has not taken back yet shows nothing once the hold is over', () => {
    show({ usageHold: null, blockedReason: `${USAGE_HOLD_REASON} is at 93 %.` });
    expect(screen.queryByTestId(USAGE)).toBeNull();
    expect(screen.queryByTestId(BLOCKED)).toBeNull();
  });
});
