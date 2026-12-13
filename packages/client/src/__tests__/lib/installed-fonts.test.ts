import { describe, expect, test } from 'bun:test';

import { createInstalledFonts, normalizeFamilies } from '@/platform/web/installed-fonts';

describe('installed fonts', () => {
  test('the desktop app lists the system fonts without asking', async () => {
    let calls = 0;
    const fonts = createInstalledFonts({
      listSystemFonts: async () => {
        calls += 1;
        return ['Fira Code', 'arial', 'Arial', '.SF NS'];
      },
    });
    expect(await fonts.canListSilently()).toBe(true);
    const result = await fonts.list();
    expect(result._unsafeUnwrap()).toEqual(['arial', 'Fira Code']);
    // Cached for the session.
    await fonts.list();
    expect(calls).toBe(1);
  });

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

  test('a failing desktop command is unsupported', async () => {
    const failing = createInstalledFonts({
      listSystemFonts: async () => Promise.reject(new Error('x')),
    });
    expect((await failing.list())._unsafeUnwrapErr()).toBe('unsupported');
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

  test('family names are trimmed and deduplicated case-insensitively', () => {
    expect(normalizeFamilies([' Fira Code ', 'fira code', '', '.Hidden'])).toEqual(['Fira Code']);
  });
});
