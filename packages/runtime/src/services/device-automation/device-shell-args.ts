/**
 * What an agent or the Device panel puts in an `adb shell` command. adb joins
 * its arguments with spaces and gives the line to the phone's shell, so a value
 * is either of a shape with no shell character, or one quoted word.
 */

import { err, ok, type Result } from 'neverthrow';

import type { DeviceToolError } from './device-adb.js';

const KEYCODE = /^(KEYCODE_[A-Z0-9_]+|\d{1,4})$/;
const PACKAGE = /^[A-Za-z]\w*(\.[A-Za-z]\w*)*$/;
const ACTIVITY = /^\.?[A-Za-z_][\w$]*(\.[A-Za-z_][\w$]*)*$/;

const invalid = (message: string): Result<never, DeviceToolError> =>
  err({ code: 'invalid-arguments', message });

/** One word of the phone's shell, whatever it holds. */
function quoted(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

export function keycodeArg(value: string): Result<string, DeviceToolError> {
  return KEYCODE.test(value)
    ? ok(value)
    : invalid('key must be a known key name or an Android KEYCODE_* constant.');
}

export function packageArg(value: string): Result<string, DeviceToolError> {
  return PACKAGE.test(value)
    ? ok(value)
    : invalid('packageName must be an Android package name (e.g. com.example.app).');
}

/** `package/activity`, for `am start -n`. An inner class has a `$` in its name. */
export function componentArg(
  packageName: string,
  activity: string,
): Result<string, DeviceToolError> {
  if (!ACTIVITY.test(activity)) {
    return invalid('activity must be a class name (e.g. .MainActivity).');
  }
  return packageArg(packageName).map((name) => quoted(`${name}/${activity}`));
}

/** The `input` commands that type `value`: its lines, with Enter between them. */
export function typeCommands(value: string): string[][] {
  const commands: string[][] = [];
  for (const [index, line] of value.split(/\r\n|\r|\n/).entries()) {
    if (index > 0) commands.push(['shell', 'input', 'keyevent', 'KEYCODE_ENTER']);
    // `input text` reads `%s` as a space.
    if (line) commands.push(['shell', 'input', 'text', quoted(line.replaceAll(' ', '%s'))]);
  }
  return commands;
}
