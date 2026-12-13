import { describe, expect, test } from 'bun:test';

import { createInstalledFonts, normalizeFamilies } from '@/platform/web/installed-fonts';

describe('installed fonts', () => {
  test('a browser with the permission granted lists without a prompt', async () => {
    const fonts = createInstalledFonts({
      queryLocalFonts: async () => [{ family: 'Inter' }, { family: 'Inter' }, { family: 'Menlo' }],
      permissionState: async () => 'granted',
    });
    expect(await fonts.canListSilently()).toBe(true);
    expect((await fonts.list())._unsafeUnwrap()).toEqual(['Inter', 'Menlo']);
  });

  test('a refused permission is reported as denied, thrown or empty', async () => {
    const thrown = createInstalledFonts({
      queryLocalFonts: async () => {
        throw new DOMException('denied', 'NotAllowedError');
      },
      permissionState: async () => 'prompt',
    });
    expect(await thrown.canListSilently()).toBe(false);
    expect((await thrown.list())._unsafeUnwrapErr()).toBe('denied');
    const empty = createInstalledFonts({ queryLocalFonts: async () => [] });
    expect((await empty.list())._unsafeUnwrapErr()).toBe('denied');
  });

  test('a browser without the API cannot list fonts', async () => {
    const fonts = createInstalledFonts({});
    expect(fonts.isSupported()).toBe(false);
    expect(await fonts.canListSilently()).toBe(false);
    expect((await fonts.list())._unsafeUnwrapErr()).toBe('unsupported');
  });

  test('the Electron desktop app lists local fonts silently via queryLocalFonts', async () => {
    const fonts = createInstalledFonts({
      queryLocalFonts: async () => [{ family: 'JetBrains Mono' }, { family: 'Inter' }],
      autoGrantsLocalFonts: true,
    });
    expect(fonts.isSupported()).toBe(true);
    expect(await fonts.canListSilently()).toBe(true);
    expect((await fonts.list())._unsafeUnwrap()).toEqual(['Inter', 'JetBrains Mono']);
  });

  test('the list is read once per session', async () => {
    let calls = 0;
    const fonts = createInstalledFonts({
      queryLocalFonts: async () => {
        calls += 1;
        return [
          { family: 'Fira Code' },
          { family: 'arial' },
          { family: 'Arial' },
          { family: '.SF NS' },
        ];
      },
      autoGrantsLocalFonts: true,
    });
    expect((await fonts.list())._unsafeUnwrap()).toEqual(['arial', 'Fira Code']);
    await fonts.list();
    expect(calls).toBe(1);
  });

  test('family names are trimmed and deduplicated case-insensitively', () => {
    expect(normalizeFamilies([' Fira Code ', 'fira code', '', '.Hidden'])).toEqual(['Fira Code']);
  });
});
