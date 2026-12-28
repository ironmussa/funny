/** A device plugged in by USB that the computer cannot read (openspec `device-connect-phone`). */
import { expect, test, vi } from 'bun:test';

import { createUsbFaultReader, hasUsbFault } from '../../services/device-automation/usb-fault.js';

// Recorded from a phone on a cable without working data wires (Linux 7.0).
const UNREADABLE = `usb usb3-port1: Cannot enable. Maybe the USB cable is bad?
usb usb3-port1: attempt power cycle
usb usb3-port1: Cannot enable. Maybe the USB cable is bad?
usb usb3-port1: unable to enumerate USB device`;
const READ = 'usb 3-1: New USB device found, idVendor=18d1, idProduct=4ee7, bcdDevice= 5.15';

test.each([
  ['the last device could not be read', UNREADABLE, true],
  ['another cable worked afterwards', `${UNREADABLE}\n${READ}`, false],
  ['a second device could not be read', `${READ}\n${UNREADABLE}`, true],
  ['the kernel is still trying', UNREADABLE.split('\n').slice(0, 2).join('\n'), false],
  ['nothing was plugged in, or the log cannot be read', '', false],
])('%s', (_name, log, fault) => {
  expect(hasUsbFault(log)).toBe(fault);
});

test('the log is read once for the dialog’s polls of a few seconds', async () => {
  let time = 0;
  const read = vi.fn(async () => UNREADABLE);
  const fault = createUsbFaultReader(read, () => time);
  expect([await fault(), await fault()]).toEqual([true, true]);
  expect(read).toHaveBeenCalledTimes(1);
  time = 3_000;
  read.mockResolvedValue(`${UNREADABLE}\n${READ}`);
  expect(await fault()).toBe(false);
});
