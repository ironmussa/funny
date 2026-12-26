import type { TFunction } from 'i18next';

/** A time of day in the user's language: "5:00 AM", "5:00". */
function timeOf(hour: string, minute: string, language: string): string {
  return new Date(2024, 0, 1, Number(hour), Number(minute)).toLocaleTimeString(language, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Cron's weekday, where both 0 and 7 are Sunday: 2023-12-31 was one. */
function weekdayOf(day: string, language: string): string {
  return new Date(2023, 11, 31 + Number(day)).toLocaleDateString(language, { weekday: 'long' });
}

/** "Every 15 minutes", "Every 2 hours", or null when it does not repeat within a day. */
function intervalLabel(t: TFunction, cron: string): string | null {
  const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
  if (minutes) return t('automationSchedule.everyMinutes', { count: Number(minutes[1]) });
  if (cron === '0 * * * *') return t('automationSchedule.everyHours', { count: 1 });
  const hours = /^0 \*\/(\d+) \* \* \*$/.exec(cron);
  return hours ? t('automationSchedule.everyHours', { count: Number(hours[1]) }) : null;
}

/** A cron expression in words, or the expression itself when it is not a common one. */
export function scheduleLabel(t: TFunction, language: string, cron: string): string {
  const pattern = cron.trim().replace(/\s+/g, ' ');
  const interval = intervalLabel(t, pattern);
  if (interval) return interval;
  const [, minute, hour, monthDay, weekday] =
    /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|[0-7]|1-5)$/.exec(pattern) ?? [];
  if (!minute || !hour || !monthDay || !weekday) return cron;
  const time = timeOf(hour, minute, language);
  if (monthDay !== '*') {
    // Cron runs on either day when both are set: rare enough to show as written.
    return weekday === '*' ? t('automationSchedule.monthly', { day: monthDay, time }) : cron;
  }
  if (weekday === '*') return t('automationSchedule.daily', { time });
  if (weekday === '1-5') return t('automationSchedule.weekdays', { time });
  return t('automationSchedule.weekly', { day: weekdayOf(weekday, language), time });
}
