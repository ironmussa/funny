/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: value-object
 * @domain layer: domain
 *
 * What an agent may ask of `device_act`.
 */

import { z } from 'zod';

/** The key names an agent may use besides `KEYCODE_*`. */
export const KEY_CODE_MAP = new Map<string, string>(
  Object.entries({
    home: 'KEYCODE_HOME',
    back: 'KEYCODE_BACK',
    recents: 'KEYCODE_APP_SWITCH',
    enter: 'KEYCODE_ENTER',
    delete: 'KEYCODE_DEL',
    tab: 'KEYCODE_TAB',
    escape: 'KEYCODE_ESCAPE',
    power: 'KEYCODE_POWER',
    volume_up: 'KEYCODE_VOLUME_UP',
    volume_down: 'KEYCODE_VOLUME_DOWN',
    menu: 'KEYCODE_MENU',
  }),
);

export const actArgs = {
  action: z
    .enum([
      'tap',
      'long_press',
      'swipe',
      'pinch',
      'rotate',
      'two_finger_pan',
      'type',
      'key',
      'launch_app',
      'stop_app',
      'install_apk',
    ])
    .describe('Action to perform on the device.'),
  serial: z.string().min(1).optional().describe('Target device serial (optional).'),
  ref: z.string().optional().describe('Ref (@eN) from the latest device_snapshot.'),
  x: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('X coordinate on the screenshot (alternative to ref).'),
  y: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Y coordinate on the screenshot (alternative to ref).'),
  toX: z.number().int().min(0).optional().describe('Target X for swipe and two_finger_pan.'),
  toY: z.number().int().min(0).optional().describe('Target Y for swipe and two_finger_pan.'),
  scale: z
    .number()
    .min(0.1)
    .max(10)
    .optional()
    .describe('For pinch: above 1 spreads the fingers (zoom in), below 1 closes them.'),
  degrees: z
    .number()
    .min(-360)
    .max(360)
    .optional()
    .describe('For rotate: how far the two fingers turn; positive is clockwise.'),
  durationMs: z
    .number()
    .int()
    .min(50)
    .max(5_000)
    .optional()
    .describe('Duration in ms for swipe, two_finger_pan or long_press.'),
  text: z.string().optional().describe('Text to type (for action="type").'),
  key: z
    .string()
    .optional()
    .describe('Key name (home, back, recents, enter, delete, power, or KEYCODE_*).'),
  packageName: z
    .string()
    .optional()
    .describe('Android package name, or bundle id on iOS (for launch_app / stop_app).'),
  activity: z
    .string()
    .optional()
    .describe('Optional activity component for launch_app (e.g. .MainActivity).'),
  apkPath: z
    .string()
    .optional()
    .describe('Path on the runner of the APK, or of the .app / .ipa on iOS (for install_apk).'),
  screen: z
    .boolean()
    .optional()
    .describe(
      'Answer with the screen after the action, with new refs (default true). Pass false for a game or canvas, or for a quick series of actions: each is then about a second faster.',
    ),
};

export interface DeviceActArgs {
  action:
    | 'tap'
    | 'long_press'
    | 'swipe'
    | 'pinch'
    | 'rotate'
    | 'two_finger_pan'
    | 'type'
    | 'key'
    | 'launch_app'
    | 'stop_app'
    | 'install_apk';
  serial?: string;
  ref?: string;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  scale?: number;
  degrees?: number;
  durationMs?: number;
  text?: string;
  key?: string;
  packageName?: string;
  activity?: string;
  apkPath?: string;
  screen?: boolean;
}
