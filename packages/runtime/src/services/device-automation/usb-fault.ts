/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Whether something was plugged in by USB that the computer cannot read. adb
 * lists nothing then, as when nothing is plugged in; only the kernel's log tells
 * the two apart (a cable without data wires, a worn port).
 */
import { execute } from '@funny/core/git';

/** How far back the log is read: the phone may be plugged in before the dialog opens. */
const LOOK_BACK = '-5min';
/** The dialog asks every second. */
const FRESH_MS = 3_000;

const FAULT = /unable to enumerate USB device/;
const FOUND = /New USB device found/;

/** Whether the last thing plugged in could not be read; one that was read later clears it. */
export function hasUsbFault(kernelLog: string): boolean {
  const last = kernelLog
    .split('\n')
    .filter((line) => FAULT.test(line) || FOUND.test(line))
    .at(-1);
  return last !== undefined && FAULT.test(last);
}

/** The kernel's recent log; empty where it cannot be read (no journal, no permission, not Linux). */
async function readKernelLog(): Promise<string> {
  if (process.platform !== 'linux' || !Bun.which('journalctl')) return '';
  try {
    const args = ['--dmesg', '--boot', '--since', LOOK_BACK, '--output', 'cat', '--no-pager'];
    return (await execute('journalctl', args, { timeout: 2_000, reject: false })).stdout;
  } catch {
    return '';
  }
}

export function createUsbFaultReader(read = readKernelLog, now = Date.now) {
  let kept: { at: number; fault: Promise<boolean> } | null = null;
  return (): Promise<boolean> => {
    if (!kept || now() - kept.at >= FRESH_MS) kept = { at: now(), fault: read().then(hasUsbFault) };
    return kept.fault;
  };
}

/** Whether this computer has a USB device it cannot read. */
export const usbFault = createUsbFaultReader();
