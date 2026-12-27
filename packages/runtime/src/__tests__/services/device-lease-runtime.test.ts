import { afterEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';

import { isEmulatorProcess } from '../../services/device-automation/device-lease-runtime.js';

let child: ChildProcess | null = null;
afterEach(() => {
  child?.kill('SIGKILL');
  child = null;
});

test.skipIf(process.platform !== 'linux')(
  'an emulator’s process is known by its AVD, until it exits',
  async () => {
    // `-c` leaves the emulator's own arguments in the command line of a plain shell.
    child = spawn('/bin/sh', ['-c', 'read _', 'emulator', '-avd', 'dvb_test'], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const pid = child.pid!;
    await new Promise((resolve) => child!.once('spawn', resolve));
    expect(isEmulatorProcess(pid, 'dvb_test')).toBe(true);
    // A reused pid runs something else.
    expect(isEmulatorProcess(pid, 'Pixel_8')).toBe(false);
    expect(isEmulatorProcess(process.pid, 'dvb_test')).toBe(false);

    const exited = new Promise((resolve) => child!.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
    expect(isEmulatorProcess(pid, 'dvb_test')).toBe(false);
  },
);
