/**
 * The banner of a factory paused by its member's account usage limit (openspec
 * factory-account-limit-pause): until when, with or without a reset time, and
 * Resume now only for a member who may steer.
 */
import { beforeEach, describe, expect, test, vi, type Mock, mock } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const mocks = ((): { resume: Mock<(...args: any[]) => any>; canSteer: boolean } => ({
  resume: vi.fn(),
  canSteer: true,
}))();

mock.module('@/data/projects/hooks', () => ({ useCanSteerProject: () => mocks.canSteer }));
mock.module('@/data/factory/actions', () => ({
  resumeFactoryAccountLimit: (...args: unknown[]) => mocks.resume(...args),
}));
mock.module('@/lib/toast-error', () => ({ toastError: vi.fn() }));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (
      _k: string,
      fallback?: string | Record<string, unknown>,
      vars?: Record<string, unknown>,
    ) => {
      const values = typeof fallback === 'string' ? vars : fallback;
      const text = typeof fallback === 'string' ? fallback : String(values?.defaultValue ?? _k);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values?.[name] ?? ''));
    },
  }),
}));

import { FactoryAccountLimitBanner } from '@/components/factory-board/FactoryAccountLimitBanner';

const PREFIX = 'banner';
const paused = (resetsAt: string | null) => ({
  state: 'paused' as const,
  resetsAt,
  window: resetsAt ? 'five_hour' : null,
  openedAt: '2026-12-15T15:00:00.000Z',
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canSteer = true;
  mocks.resume.mockImplementation(() => okAsync({}));
});

describe('FactoryAccountLimitBanner', () => {
  test('says until when the factory is paused, in local time', () => {
    const resetsAt = '2026-12-15T19:40:00.000Z';
    render(
      <FactoryAccountLimitBanner
        projectId="p1"
        accountLimit={paused(resetsAt)}
        testIdPrefix={PREFIX}
      />,
    );
    const time = new Date(resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(screen.getByTestId(`${PREFIX}-title`)).toHaveTextContent(
      `Factory paused: Account usage limit until ${time}`,
    );
  });

  test('says when the reset time is unknown', () => {
    render(
      <FactoryAccountLimitBanner
        projectId="p1"
        accountLimit={paused(null)}
        testIdPrefix={PREFIX}
      />,
    );
    expect(screen.getByTestId(`${PREFIX}-title`)).toHaveTextContent(
      'Account usage limit, reset time unknown',
    );
  });

  test('Resume now lifts the pause of the project', () => {
    render(
      <FactoryAccountLimitBanner
        projectId="p1"
        accountLimit={paused(null)}
        testIdPrefix={PREFIX}
      />,
    );
    fireEvent.click(screen.getByTestId(`${PREFIX}-resume`));
    expect(mocks.resume).toHaveBeenCalledWith('p1');
  });

  test('a member who may not steer is not offered Resume now', () => {
    mocks.canSteer = false;
    render(
      <FactoryAccountLimitBanner
        projectId="p1"
        accountLimit={paused(null)}
        testIdPrefix={PREFIX}
      />,
    );
    expect(screen.queryByTestId(`${PREFIX}-resume`)).toBeNull();
  });
});
