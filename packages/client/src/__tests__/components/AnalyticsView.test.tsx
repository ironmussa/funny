import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { err } from 'neverthrow';
import { MemoryRouter } from 'react-router-dom';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: string | { defaultValue?: string }) =>
      typeof opts === 'string' ? opts : (opts?.defaultValue ?? key),
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const mocks = (() => ({ analyticsOverview: vi.fn(), analyticsTimeline: vi.fn() }))();
mock.module('@/lib/api', () => ({
  api: { analyticsOverview: mocks.analyticsOverview, analyticsTimeline: mocks.analyticsTimeline },
}));
mock.module('@/data/projects/hooks', () => ({ useProjects: () => [] }));

const { AnalyticsView } = await import('@/components/AnalyticsView');

/** A request the test settles by hand, with the API's "no data" result. */
function deferredEmpty() {
  let settle = () => {};
  const promise = new Promise((resolve) => {
    settle = () => resolve(err({ message: 'none' }));
  });
  return { promise, settle };
}

beforeEach(() => {
  mocks.analyticsOverview.mockReset();
  mocks.analyticsTimeline.mockReset();
});
afterEach(cleanup);

describe('AnalyticsView loading', () => {
  test('loads on mount, and a filter change shows loading until its own request settles', async () => {
    const first = deferredEmpty();
    const second = deferredEmpty();
    mocks.analyticsOverview.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mocks.analyticsTimeline.mockReturnValue(Promise.resolve(err({ message: 'none' })));

    render(
      <MemoryRouter initialEntries={['/analytics']}>
        <AnalyticsView />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('analytics-loading')).toBeTruthy();

    // Switch the range while the first request is still pending.
    fireEvent.click(screen.getByTestId('analytics-time-range-week'));
    expect(mocks.analyticsOverview).toHaveBeenLastCalledWith(undefined, 'week');

    // The superseded request settling does not end the newer one's loading.
    await act(async () => first.settle());
    expect(screen.getByTestId('analytics-loading')).toBeTruthy();

    await act(async () => second.settle());
    expect(screen.queryByTestId('analytics-loading')).toBeNull();
    expect(screen.getByTestId('analytics-no-data')).toBeTruthy();
  });

  test('a superseded request that settles last does not bring the loading back', async () => {
    const first = deferredEmpty();
    const second = deferredEmpty();
    mocks.analyticsOverview.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mocks.analyticsTimeline.mockReturnValue(Promise.resolve(err({ message: 'none' })));

    render(
      <MemoryRouter initialEntries={['/analytics']}>
        <AnalyticsView />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('analytics-time-range-week'));

    // The newer request settles first, then the superseded one.
    await act(async () => second.settle());
    expect(screen.queryByTestId('analytics-loading')).toBeNull();
    await act(async () => first.settle());
    expect(screen.queryByTestId('analytics-loading')).toBeNull();
    expect(screen.getByTestId('analytics-no-data')).toBeTruthy();
  });
});
