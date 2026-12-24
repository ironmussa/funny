/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: value-object
 * @domain layer: infrastructure
 *
 * The parts of agent-browser's `--json` output funny reads, as zod schemas,
 * written from what version 0.45.1 printed in the spike (`design.md`; the
 * shapes of the other commands are recorded there and get a schema with the
 * code that runs them). Parsed at the CLI boundary (`agent-browser.ts`);
 * unknown fields such as `lifecycle` are dropped.
 */

import { z } from 'zod';

/** `snapshot`: the tree text and the refs it names. */
export const snapshotDataSchema = z.object({
  snapshot: z.string(),
  origin: z.string().optional(),
  refs: z.record(z.string(), z.object({ role: z.string(), name: z.string().optional() })),
});

/**
 * `screenshot --annotate <file>`: the elements labelled on the image, label `N`
 * for ref `eN`. The field is left out when there is none to label.
 */
export const annotatedScreenshotSchema = z.object({
  annotations: z.array(z.object({ ref: z.string().regex(/^e\d+$/) })).default([]),
});

/** `get box <sel>`: CSS pixels of the element's box. */
export const boxDataSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

/** `open <url>`. */
export const openDataSchema = z.object({
  url: z.string(),
  title: z.string().optional(),
  targetId: z.string().optional(),
});

/** `get cdp-url`: the browser's DevTools WebSocket URL (D3). */
export const cdpUrlDataSchema = z.object({ cdpUrl: z.string().startsWith('ws://') });

/** `tab new <url>`. */
export const tabNewDataSchema = z.object({
  tabId: z.string(),
  targetId: z.string(),
  url: z.string(),
});

/** Commands whose `data` funny does not read (`close`, `tab close`, …). */
export const ignoredDataSchema = z.unknown();

/** `tab list`. */
export const tabListDataSchema = z.object({
  tabs: z.array(z.object({ targetId: z.string(), url: z.string() })),
});
