import { afterEach, describe, expect, test } from 'bun:test';

import { activeFontStack, subscribeActiveFonts } from '@/platform/web/active-fonts';

const root = document.documentElement;

afterEach(async () => {
  root.removeAttribute('style');
  await Promise.resolve();
});

/** Resolves when the observer of `<html>` has told its listeners. */
function nextChange(change: () => void): Promise<void> {
  return new Promise((resolve) => {
    const stop = subscribeActiveFonts(() => {
      stop();
      resolve();
    });
    change();
  });
}

describe('activeFontStack', () => {
  // Regression: Monaco, the terminal and the text measurements named JetBrains Mono
  // themselves, whatever font the theme or the user had.
  test('is the font of the CSS variable, and follows it', async () => {
    await nextChange(() => root.style.setProperty('--font-mono', "'Geist Mono', monospace"));
    expect(activeFontStack('--font-mono')).toBe("'Geist Mono', monospace");
    await nextChange(() => root.style.setProperty('--font-mono', "'Iosevka', monospace"));
    expect(activeFontStack('--font-mono')).toBe("'Iosevka', monospace");
  });

  test('the reading font is the interface font until it is chosen', async () => {
    await nextChange(() => root.style.setProperty('--font-sans', "'Noto Sans', sans-serif"));
    expect(activeFontStack('--font-reading')).toBe("'Noto Sans', sans-serif");
    await nextChange(() => root.style.setProperty('--font-reading', "'Literata', serif"));
    expect(activeFontStack('--font-reading')).toBe("'Literata', serif");
  });
});
