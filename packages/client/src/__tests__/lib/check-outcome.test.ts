import { beforeAll, describe, expect, test } from 'bun:test';

import type { CICheck } from '@funny/shared';
import { createInstance, type TFunction } from 'i18next';

import { checkOutcomeText } from '@/lib/check-outcome';
import en from '@/locales/en/translation.json';
import es from '@/locales/es/translation.json';
import pt from '@/locales/pt/translation.json';

const translators: Partial<Record<string, TFunction>> = {};

beforeAll(async () => {
  const i18n = createInstance();
  await i18n.init({
    lng: 'en',
    interpolation: { escapeValue: false },
    resources: { en: { translation: en }, es: { translation: es }, pt: { translation: pt } },
  });
  for (const lng of ['en', 'es', 'pt']) translators[lng] = i18n.getFixedT(lng);
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function text(over: Partial<CICheck>, lng = 'en'): string {
  const check: CICheck = {
    id: 1,
    name: 'lint',
    status: 'completed',
    conclusion: 'success',
    html_url: null,
    started_at: '2026-11-19T10:00:00Z',
    completed_at: '2026-11-19T10:03:04Z',
    app_name: null,
    ...over,
  };
  return checkOutcomeText(check, translators[lng]!);
}

describe('checkOutcomeText', () => {
  test('a finished check says how long it took', () => {
    expect(text({})).toBe('Successful in 3m 4s');
    expect(text({ conclusion: 'failure' })).toBe('Failed after 3m 4s');
    expect(text({ conclusion: 'timed_out' })).toBe('Timed out after 3m 4s');
    expect(text({ conclusion: 'cancelled' })).toBe('Cancelled after 3m 4s');
    expect(text({ conclusion: 'neutral' })).toBe('Completed in 3m 4s');
    expect(text({}, 'es')).toBe('Correcto en 3m 4s');
    expect(text({}, 'pt')).toBe('Bem-sucedido em 3m 4s');
  });

  test('a skipped check says how long ago, not its duration', () => {
    expect(text({ conclusion: 'skipped', completed_at: minutesAgo(50) })).toBe('Skipped 50m ago');
  });

  test('a check that has not finished says when it started', () => {
    const running = { status: 'in_progress', conclusion: null, completed_at: null } as const;
    expect(text({ ...running, started_at: minutesAgo(5) })).toBe('Started 5m ago');
    expect(text({ ...running, started_at: minutesAgo(0) })).toBe('Started just now');
  });

  test('a check without times says its state alone', () => {
    const untimed = { started_at: null, completed_at: null };
    expect(text(untimed)).toBe('Succeeded');
    expect(text({ ...untimed, conclusion: 'skipped' })).toBe('Skipped');
    expect(text({ ...untimed, conclusion: 'neutral' })).toBe('Completed');
    expect(text({ ...untimed, status: 'queued', conclusion: null })).toBe('Queued');
    expect(text({ ...untimed, status: 'in_progress', conclusion: null })).toBe('In progress');
  });
});
