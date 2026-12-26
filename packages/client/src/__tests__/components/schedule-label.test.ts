import { describe, expect, test } from 'bun:test';

import i18n from 'i18next';

import { scheduleLabel } from '@/components/automation-settings/schedule-label';
import en from '@/locales/en/translation.json';

describe('scheduleLabel', () => {
  const instance = i18n.createInstance();
  void instance.init({
    lng: 'en',
    initAsync: false,
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  // Intl separates the time from AM/PM with a narrow no-break space.
  const label = (cron: string) => scheduleLabel(instance.t, 'en', cron).replace(/\s/g, ' ');

  test.each([
    ['*/15 * * * *', 'Every 15 minutes'],
    ['0 * * * *', 'Every hour'],
    ['0 */6 * * *', 'Every 6 hours'],
    ['30 4 * * *', 'Daily at 4:30 AM'],
    ['0 9 * * 1-5', 'Weekdays at 9:00 AM'],
    ['0 5 * * 1', 'Monday at 5:00 AM'],
    ['0 5 * * 7', 'Sunday at 5:00 AM'],
    ['0 4 1 * *', 'Day 1 of each month at 4:00 AM'],
  ])('%s reads %s', (cron, expected) => {
    expect(label(cron)).toBe(expected);
  });

  test('an uncommon expression stays as written', () => {
    for (const cron of ['0 5 1 * 1', '0 5 * 3 *', '5,10 * * * *', '0 9 * * 1,3']) {
      expect(label(cron)).toBe(cron);
    }
  });
});
