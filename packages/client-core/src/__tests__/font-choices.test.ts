import { describe, expect, test } from 'bun:test';

import {
  createClientPreferencesStore,
  installedFontChoice,
  installedFontFamily,
  parseFontChoice,
  PREFERENCE_KEYS,
  sanitizeFontFamilyName,
} from '../stores/preferences';
import { createInMemoryPlatform } from '../testing/in-memory-platform';

const SLOT = { fallback: 'theme', allowInherit: false } as const;
const CHILD_SLOT = { fallback: 'inherit', allowInherit: true } as const;

function storeWith(storage: Record<string, string>) {
  const host = createInMemoryPlatform({ storage });
  const store = createClientPreferencesStore({
    storage: host.platform.storage,
    diagnostics: host.platform.diagnostics,
    defaultHiddenPromptModels: () => [],
  });
  return { host, store };
}

describe('font choices', () => {
  test('keeps the ids saved before installed fonts existed', () => {
    for (const id of ['theme', 'system', 'geist', 'noto', 'jetbrains-mono', 'geist-mono']) {
      expect(parseFontChoice(id, SLOT)).toBe(id);
    }
  });

  test('accepts inherit only for a slot with a parent', () => {
    expect(parseFontChoice('inherit', SLOT)).toBe('theme');
    expect(parseFontChoice('inherit', CHILD_SLOT)).toBe('inherit');
    expect(parseFontChoice(null, CHILD_SLOT)).toBe('inherit');
  });

  test('falls back on values that are neither a catalog id nor a family', () => {
    expect(parseFontChoice('Not a font!', SLOT)).toBe('theme');
    expect(parseFontChoice('family:', SLOT)).toBe('theme');
    expect(parseFontChoice('family:   ', SLOT)).toBe('theme');
  });

  test('strips what could end or extend a CSS font-family value', () => {
    expect(sanitizeFontFamilyName('Fira Code"; color: red; } body { x: "')).toBe(
      'Fira Code color: red body x:',
    );
    expect(sanitizeFontFamilyName("Comic', serif")).toBe('Comic serif');
    expect(sanitizeFontFamilyName('a\\b\u0000c')).toBe('abc');
    expect(sanitizeFontFamilyName('x'.repeat(300))?.length).toBe(100);
    expect(installedFontChoice('  Berkeley   Mono ')).toBe('family:Berkeley Mono');
    expect(installedFontFamily('family:Berkeley Mono')).toBe('Berkeley Mono');
    expect(installedFontFamily('geist')).toBeNull();
  });

  test('a stored family is sanitized when read', () => {
    expect(parseFontChoice('family:Evil"}', SLOT)).toBe('family:Evil');
  });

  test('a stored extra-large size is kept, an unknown one is the default', () => {
    expect(storeWith({ [PREFERENCE_KEYS.fontSize]: 'extra-large' }).store.getState().fontSize).toBe(
      'extra-large',
    );
    expect(storeWith({ [PREFERENCE_KEYS.fontSize]: 'huge' }).store.getState().fontSize).toBe(
      'default',
    );
  });

  test('loads, writes and syncs the reading and terminal fonts and ligatures', () => {
    const { host, store } = storeWith({ [PREFERENCE_KEYS.monoFont]: 'jetbrains-mono' });
    expect(store.getState()).toMatchObject({
      monoFont: 'jetbrains-mono',
      readingFont: 'inherit',
      terminalFont: 'inherit',
      codeLigatures: false,
    });
    store.getState().setTerminalFont('family:MesloLGS Nerd Font');
    store.getState().setReadingFont('literata');
    store.getState().setCodeLigatures(true);
    expect(host.controls.storageSnapshot()).toMatchObject({
      [PREFERENCE_KEYS.terminalFont]: 'family:MesloLGS Nerd Font',
      [PREFERENCE_KEYS.readingFont]: 'literata',
      [PREFERENCE_KEYS.codeLigatures]: '1',
    });
    host.controls.setStorage(PREFERENCE_KEYS.terminalFont, 'inherit');
    host.controls.setStorage(PREFERENCE_KEYS.codeLigatures, '0');
    expect(store.getState()).toMatchObject({ terminalFont: 'inherit', codeLigatures: false });
    store.dispose();
  });

  test('a setter stores the sanitized value', () => {
    const { host, store } = storeWith({});
    store.getState().setUiFont('family:Inter"}');
    expect(store.getState().uiFont).toBe('family:Inter');
    expect(host.controls.storageSnapshot()[PREFERENCE_KEYS.uiFont]).toBe('family:Inter');
    store.dispose();
  });
});
