import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { avdHome, coldBootAvds, iniValue } from '../../services/device-automation/avd-config';

let root = '';
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = '';
});

/** An `avd` folder like Android Studio's: `<name>.ini` pointing at `<name>.avd/config.ini`. */
function writeAvd(home: string, name: string, config: string, pointer?: string): void {
  const folder = join(home, `${name}.avd`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'config.ini'), config);
  writeFileSync(join(home, `${name}.ini`), pointer ?? `avd.ini.encoding=UTF-8\npath=${folder}\n`);
}

describe('iniValue', () => {
  test('reads a key with or without spaces around the sign', () => {
    expect(iniValue('a=1\nfastboot.forceColdBoot = yes\n', 'fastboot.forceColdBoot')).toBe('yes');
    expect(iniValue('a=1', 'b')).toBeNull();
  });
});

describe('avdHome', () => {
  test('follows the SDK’s variables in its order', () => {
    expect(avdHome({ ANDROID_AVD_HOME: '/x' }, '/home/u')).toBe('/x');
    expect(avdHome({ ANDROID_USER_HOME: '/u' }, '/home/u')).toBe('/u/avd');
    expect(avdHome({ ANDROID_SDK_HOME: '/s' }, '/home/u')).toBe('/s/.android/avd');
    expect(avdHome({}, '/home/u')).toBe('/home/u/.android/avd');
  });
});

describe('coldBootAvds', () => {
  test('names the AVDs whose own configuration forces a cold boot', async () => {
    root = mkdtempSync(join(tmpdir(), 'avd-config-'));
    const home = join(root, 'avd');
    writeAvd(home, 'cold', 'hw.ramSize=2048\nfastboot.forceColdBoot=yes\n');
    writeAvd(home, 'quick', 'fastboot.forceColdBoot=no\nfastboot.forceFastBoot=yes\n');
    writeAvd(home, 'plain', 'hw.ramSize=2048\n');
    // An AVD moved with its folder: only the relative path still points at it.
    writeAvd(
      home,
      'moved',
      'fastboot.forceColdBoot=yes\n',
      'path=/gone/moved.avd\npath.rel=avd/moved.avd\n',
    );

    expect(await coldBootAvds(['cold', 'quick', 'plain', 'moved', 'missing'], home)).toEqual([
      'cold',
      'moved',
    ]);
  });
});
