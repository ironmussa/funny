import { afterEach, describe, expect, test } from 'bun:test';

import type { PhoneProblem } from '@funny/shared/phone-connect';
import { cleanup, screen } from '@testing-library/react';

import { PhoneProblems } from '@/components/device-panel/PhoneProblems';
import en from '@/locales/en/translation.json';
import es from '@/locales/es/translation.json';
import pt from '@/locales/pt/translation.json';

import { renderWithProviders } from '../helpers/render';

afterEach(cleanup);

const usb = { serial: 'R58M12345AB', transport: 'usb' } as const;
const wifi = { serial: '192.168.1.5:41235', transport: 'wifi' } as const;

/** A dotted key's text, as i18next finds it. */
const textOf = (locale: typeof en | typeof es | typeof pt, key: string) =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], locale);

describe('PhoneProblems', () => {
  const cases: Array<[PhoneProblem, string]> = [
    [{ ...usb, problem: 'unauthorized' }, 'unauthorized.usb'],
    [{ ...wifi, problem: 'unauthorized' }, 'unauthorized.wifi'],
    [{ ...usb, problem: 'offline' }, 'offline.usb'],
    [{ ...wifi, problem: 'offline' }, 'offline.wifi'],
    [{ ...usb, problem: 'no-permissions' }, 'no-permissions'],
    [{ ...usb, problem: 'other' }, 'other'],
  ];

  test.each(cases)('says what to do: %o', (problem, key) => {
    const texts = [en, es, pt].map((locale) => textOf(locale, `devicePanel.phone.problem.${key}`));
    for (const text of texts) expect(text).toBeString();
    expect(new Set(texts).size).toBe(3);

    renderWithProviders(<PhoneProblems problems={[problem]} />);
    const row = screen.getByTestId(`device-phone-problem-${problem.serial}`);
    expect(row).toHaveTextContent(problem.serial);
    expect(row.textContent).not.toBe(problem.serial);
  });

  test('shows nothing without problems', () => {
    renderWithProviders(<PhoneProblems problems={[]} />);
    expect(screen.queryByTestId('device-phone-problems')).toBeNull();
  });
});
