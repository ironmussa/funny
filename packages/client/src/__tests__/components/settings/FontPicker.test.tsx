import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { InstalledFontsError } from '@/platform/web/installed-fonts';

import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (
      key: string,
      fallbackOrOpts?: string | Record<string, unknown>,
      opts?: Record<string, unknown>,
    ) => {
      const text = typeof fallbackOrOpts === 'string' ? fallbackOrOpts : key;
      const values = (typeof fallbackOrOpts === 'object' ? fallbackOrOpts : opts) ?? {};
      return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name] ?? ''));
    },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const toastError = vi.fn();
mock.module('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), error: toastError },
}));

/** What the fake platform answers for installed fonts. */
let platform: {
  supported: boolean;
  silent: boolean;
  list: () => ResultAsync<string[], InstalledFontsError>;
};
mock.module('@/platform/web/installed-fonts', () => ({
  installedFonts: {
    isSupported: () => platform.supported,
    canListSilently: async () => platform.silent,
    list: () => platform.list(),
  },
}));

/** Fonts the fake canvas "has", and which of them are proportional. */
let installed = new Set<string>();
let proportional = new Set<string>();
mock.module('@/lib/font-detection', () => ({
  canvasMeasurer: () => ({}),
  isFamilyAvailable: (_: unknown, family: string) => installed.has(family),
  isMonospaceFamily: (_: unknown, family: string) => !proportional.has(family),
}));

// cmdk scrolls the active item into view; the test DOM has no layout.
Element.prototype.scrollIntoView ??= () => {};

const { FontPicker } = await import('@/components/settings/FontPicker');

async function open(testId: string) {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testId));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('FontPicker', () => {
  beforeEach(() => {
    platform = { supported: true, silent: false, list: () => okAsync(['Fira Code', 'Arial']) };
    installed = new Set(['Fira Code', 'Arial']);
    proportional = new Set(['Arial']);
    toastError.mockClear();
  });

  test('offers the catalog fonts that suit the slot, drawn in their own face', async () => {
    renderWithProviders(<FontPicker slot="code" value="theme" onChange={vi.fn()} testId="p" />);
    await open('p');
    expect(screen.getByTestId('p-fira-code')).toBeInTheDocument();
    // Interface fonts are not offered for code.
    expect(screen.queryByTestId('p-inter')).toBeNull();
    const label = screen.getByTestId('p-fira-code').querySelector('span');
    expect(label?.getAttribute('style')).toContain('Fira Code Variable');
  });

  test('the reading slot follows the interface font by default', async () => {
    renderWithProviders(
      <FontPicker slot="reading" value="inherit" onChange={vi.fn()} testId="p" />,
    );
    expect(screen.getByTestId('p')).toHaveTextContent('Same as interface font');
    await open('p');
    expect(screen.getByTestId('p-literata')).toBeInTheDocument();
  });

  test('lists installed fonts after the user asks, and picks one', async () => {
    const onChange = vi.fn();
    renderWithProviders(<FontPicker slot="ui" value="theme" onChange={onChange} testId="p" />);
    await open('p');
    await act(async () => {
      fireEvent.click(screen.getByTestId('p-show-installed'));
    });
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByTestId('p-installed-Arial'));
    });
    expect(onChange).toHaveBeenCalledWith('family:Arial');
  });

  test('lists installed fonts at once where no prompt is needed', async () => {
    platform.silent = true;
    renderWithProviders(<FontPicker slot="ui" value="theme" onChange={vi.fn()} testId="p" />);
    await open('p');
    await settle();
    expect(screen.getByTestId('p-installed-Fira Code')).toBeInTheDocument();
    expect(screen.queryByTestId('p-show-installed')).toBeNull();
  });

  test('a refused permission or an unsupported browser leaves the typed name', async () => {
    platform.list = () => errAsync('denied');
    const onChange = vi.fn();
    renderWithProviders(<FontPicker slot="ui" value="theme" onChange={onChange} testId="p" />);
    await open('p');
    await act(async () => {
      fireEvent.click(screen.getByTestId('p-show-installed'));
    });
    await settle();
    expect(screen.getByTestId('p-installed-unavailable')).toHaveTextContent('did not allow');
    await act(async () => {
      fireEvent.change(screen.getByTestId('p-search'), { target: { value: 'Charter' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('p-use-typed'));
    });
    expect(onChange).toHaveBeenCalledWith('family:Charter');
  });

  test('an unsupported browser says so without a button', async () => {
    platform.supported = false;
    renderWithProviders(<FontPicker slot="ui" value="theme" onChange={vi.fn()} testId="p" />);
    await open('p');
    expect(screen.queryByTestId('p-show-installed')).toBeNull();
    expect(screen.getByTestId('p-installed-unavailable')).toHaveTextContent('cannot list');
  });

  test('refuses a proportional font for code and keeps the choice', async () => {
    platform.silent = true;
    const onChange = vi.fn();
    renderWithProviders(<FontPicker slot="code" value="theme" onChange={onChange} testId="p" />);
    await open('p');
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByTestId('p-installed-Arial'));
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByTestId('p-installed-Fira Code'));
    });
    expect(onChange).toHaveBeenCalledWith('family:Fira Code');
  });

  test('says when the chosen font is not installed on this computer', () => {
    renderWithProviders(
      <FontPicker slot="code" value="family:Berkeley Mono" onChange={vi.fn()} testId="p" />,
    );
    expect(screen.getByTestId('p')).toHaveTextContent('Berkeley Mono');
    expect(screen.getByTestId('p-missing')).toHaveTextContent('not installed on this computer');
  });
});
