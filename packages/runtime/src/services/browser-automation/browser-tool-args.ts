/**
 * The arguments of the `browser_*` tools, as the agent sees them (served by
 * `browser-mcp-server.ts`, read by `browser-tools.ts`).
 */

import { z } from 'zod';

import { CLICK_MODIFIERS } from './page-driver.js';

export const openArgs = {
  url: z.string().optional().describe('Page to load. Omit to just open/reuse the browser.'),
  profile: z
    .enum(['persistent', 'ephemeral'])
    .optional()
    .describe(
      'persistent (default) keeps logins across sessions; ephemeral starts clean and forgets everything on close. Only applies when a new session is created.',
    ),
};

export const navigateArgs = {
  url: z.string().optional().describe('URL to load.'),
  action: z
    .enum(['back', 'forward', 'reload'])
    .optional()
    .describe('History action instead of a URL.'),
};

export const snapshotArgs = {
  screenshot: z.boolean().optional().describe('Also return a screenshot of the viewport.'),
  annotate: z
    .boolean()
    .optional()
    .describe(
      'Return the screenshot with a numbered label on each element: label 12 is ref "e12". Useful for icons and controls without a name. Implies screenshot.',
    ),
  interactive: z
    .boolean()
    .optional()
    .describe(
      'Only the elements you can act on, and headings: much shorter, but leaves out the text of the page.',
    ),
  compact: z.boolean().optional().describe('Leave out empty structural elements; keeps text.'),
  selector: z
    .string()
    .optional()
    .describe('Only the part of the page under this CSS selector, e.g. "main" or "#results".'),
};

const pointArgs = z.object({ x: z.number(), y: z.number() });

export const actArgs = {
  action: z.enum([
    'click',
    'double_click',
    'right_click',
    'hover',
    'type',
    'fill',
    'select',
    'press',
    'scroll',
    'drag',
    'upload',
  ]),
  ref: z
    .string()
    .optional()
    .describe('Element ref from the latest browser_snapshot or browser_act answer, e.g. "e12".'),
  x: z.number().optional().describe('Viewport x coordinate (CSS px), used when no ref is given.'),
  y: z.number().optional().describe('Viewport y coordinate (CSS px), used when no ref is given.'),
  modifiers: z
    .array(z.enum(CLICK_MODIFIERS))
    .optional()
    .describe('Keys held during click, double_click or right_click.'),
  text: z.string().optional().describe('Text for type / fill.'),
  key: z.string().optional().describe('Key for press, e.g. "Enter", "Control+A".'),
  values: z.array(z.string()).optional().describe('Option values or labels for select.'),
  deltaX: z.number().optional().describe('Horizontal scroll amount in px.'),
  deltaY: z.number().optional().describe('Vertical scroll amount in px (positive scrolls down).'),
  paths: z
    .array(z.string())
    .optional()
    .describe(
      'Files for upload, relative to the thread working directory (files outside it are refused).',
    ),
  to: z
    .union([z.object({ ref: z.string() }), pointArgs])
    .optional()
    .describe('Drop target for drag: a ref or viewport coordinates.'),
  observe: z
    .boolean()
    .optional()
    .describe(
      'By default the answer says what the action changed on the page, with the new refs, failed or unfinished requests and page errors. Pass false for a step whose effect you do not need, such as filling several fields one after another.',
    ),
};

export const evaluateArgs = {
  expression: z
    .string()
    .describe('JavaScript expression evaluated in the page. Promises are awaited.'),
};

export const waitForArgs = {
  text: z.string().optional().describe('Wait until this text is visible.'),
  textGone: z.string().optional().describe('Wait until this text is no longer visible.'),
  url: z.string().optional().describe('Wait until the URL contains this string.'),
  ref: z.string().optional().describe('Wait until this ref (latest snapshot) is visible.'),
  networkIdle: z
    .boolean()
    .optional()
    .describe(
      'Wait until the page has loaded and had no request in flight for 500 ms (an open EventSource does not count). A page that polls often or keeps a request open may never get there: wait for text instead.',
    ),
  control: z
    .boolean()
    .optional()
    .describe('Wait until the user hands the browser back to you (after user-has-control).'),
  timeMs: z.number().optional().describe('Fixed delay instead of a condition.'),
  timeoutMs: z.number().optional().describe('Maximum wait (default 10000, max 60000).'),
};

export const resizeArgs = {
  width: z.number().int().min(200).max(3840),
  height: z.number().int().min(200).max(2160),
};

export type Args<T extends Record<string, z.ZodTypeAny>> = z.infer<z.ZodObject<T>>;

export const dialogArgs = {
  accept: z.boolean().describe('true accepts (OK), false dismisses (Cancel).'),
  promptText: z.string().optional().describe('Answer for a prompt() dialog.'),
};

export const appearanceArgs = {
  colorScheme: z.enum(['light', 'dark']).describe('Preferred colour scheme to emulate.'),
};
