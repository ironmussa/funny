import { describe, expect, test } from 'bun:test';

import { emulatorControlBodySchema, parseStartPreferences } from '../emulator-controls';

describe('emulatorControlBodySchema', () => {
  test('takes a snapshot name made of plain characters', () => {
    const body = {
      serial: 'emulator-5554',
      action: 'snapshot-save',
      name: 'funny-20261221_0335.a',
    };
    expect(emulatorControlBodySchema.safeParse(body).success).toBe(true);
  });

  test('refuses a snapshot name that could add a console command', () => {
    for (const name of ['a b', 'a\r\nkill', '', '-leading', 'x'.repeat(65)]) {
      const body = { serial: 'emulator-5554', action: 'snapshot-load', name };
      expect(emulatorControlBodySchema.safeParse(body).success).toBe(false);
    }
  });

  test('refuses a network profile it does not know', () => {
    const body = { serial: 'emulator-5554', action: 'network', profile: 'wifi' };
    expect(emulatorControlBodySchema.safeParse(body).success).toBe(false);
  });
});

describe('parseStartPreferences', () => {
  test('reads what the panel saved, and false for what it cannot read', () => {
    expect(parseStartPreferences('{"headless":true,"saveState":false}')).toEqual({
      headless: true,
      saveState: false,
    });
    expect(parseStartPreferences('{"headless":"yes"}')).toEqual({
      headless: false,
      saveState: false,
    });
  });

  test('is null with nothing saved or text that is not JSON', () => {
    expect(parseStartPreferences(null)).toBeNull();
    expect(parseStartPreferences('{not json')).toBeNull();
  });
});
