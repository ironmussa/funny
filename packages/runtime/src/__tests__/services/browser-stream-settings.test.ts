import { describe, expect, test } from 'bun:test';

import {
  panelStreamSettings,
  planScreencast,
} from '../../services/browser-session/stream-settings.js';

const DESKTOP = { width: 1920, height: 1080 };
const PHONE = { width: 390, height: 844 };

describe('planScreencast', () => {
  test('auto sends frames at the panel size, rounded up, with the viewport aspect', () => {
    const plan = planScreencast(
      { quality: 'auto', display: { width: 900, height: 600 } },
      DESKTOP,
      false,
    );
    expect(plan).toEqual({
      maxWidth: 960,
      maxHeight: 540,
      quality: 60,
      everyNthFrame: 1,
      maxFps: 12,
    });
  });

  test('auto never sends more than the viewport', () => {
    const plan = planScreencast(
      { quality: 'auto', display: { width: 2400, height: 1600 } },
      PHONE,
      false,
    );
    expect(plan.maxWidth).toBe(390);
    expect(plan.maxHeight).toBe(844);
  });

  test('a tall phone in a wide panel is sized by the panel height', () => {
    const plan = planScreencast(
      { quality: 'auto', display: { width: 1600, height: 422 } },
      PHONE,
      false,
    );
    // 422 / 844 = half the phone: 195 px wide, rounded up to the minimum width.
    expect(plan.maxWidth).toBe(320);
  });

  test('auto without a reported panel size sends the viewport size', () => {
    expect(planScreencast({ quality: 'auto', display: null }, DESKTOP, false)).toEqual({
      maxWidth: 1920,
      maxHeight: 1080,
      quality: 60,
      everyNthFrame: 1,
      maxFps: 12,
    });
  });

  test('high sends the viewport size at a higher JPEG quality', () => {
    const plan = planScreencast(
      { quality: 'high', display: { width: 900, height: 600 } },
      DESKTOP,
      false,
    );
    expect(plan).toEqual({
      maxWidth: 1920,
      maxHeight: 1080,
      quality: 80,
      everyNthFrame: 1,
      maxFps: 20,
    });
  });

  test('saver halves the auto size, lowers the quality and skips every other frame', () => {
    const plan = planScreencast(
      { quality: 'saver', display: { width: 1600, height: 900 } },
      DESKTOP,
      false,
    );
    expect(plan).toEqual({
      maxWidth: 800,
      maxHeight: 450,
      quality: 40,
      everyNthFrame: 2,
      maxFps: 6,
    });
  });

  test('a recording always streams at high', () => {
    const plan = planScreencast(
      { quality: 'saver', display: { width: 900, height: 600 } },
      DESKTOP,
      true,
    );
    expect(plan).toEqual({
      maxWidth: 1920,
      maxHeight: 1080,
      quality: 80,
      everyNthFrame: 1,
      maxFps: 20,
    });
  });
});

describe('panelStreamSettings', () => {
  test('accepts a quality with or without a panel size', () => {
    expect(panelStreamSettings({ streamQuality: 'high' })).toEqual({
      quality: 'high',
      display: null,
    });
    expect(
      panelStreamSettings({ streamQuality: 'auto', displayWidth: 900, displayHeight: 600 }),
    ).toEqual({ quality: 'auto', display: { width: 900, height: 600 } });
  });

  test('refuses an unknown quality or a bad size', () => {
    // SAFETY: the value comes from the browser unchecked; this is what the runner may receive.
    const unknown = 'ultra' as 'auto';
    expect(panelStreamSettings({ streamQuality: unknown })).toBeNull();
    expect(panelStreamSettings({})).toBeNull();
    expect(panelStreamSettings({ streamQuality: 'auto', displayWidth: 900 })).toBeNull();
    expect(
      panelStreamSettings({ streamQuality: 'auto', displayWidth: 0, displayHeight: 600 }),
    ).toBeNull();
    expect(
      panelStreamSettings({ streamQuality: 'auto', displayWidth: 900.5, displayHeight: 600 }),
    ).toBeNull();
  });
});
