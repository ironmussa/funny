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

/** `snapshot --delta --full`: the whole tree, and the base the next delta is against. */
const fullSnapshotSchema = z.object({
  kind: z.literal('full'),
  revision: z.number(),
  tree: z.string(),
});

/** What `snapshot --delta` and `--observe` answer: the whole tree, or a splice of its lines. */
const deltaSnapshotSchema = z.discriminatedUnion('kind', [
  fullSnapshotSchema,
  z.object({ kind: z.literal('unchanged'), revision: z.number(), baseRevision: z.number() }),
  z.object({
    kind: z.literal('delta'),
    revision: z.number(),
    baseRevision: z.number(),
    treeChange: z
      .object({
        startLine: z.number().int(),
        deleteCount: z.number().int(),
        lines: z.array(z.string()),
      })
      .optional(),
  }),
]);

export type FullSnapshot = z.output<typeof fullSnapshotSchema>;
export type DeltaSnapshot = z.output<typeof deltaSnapshotSchema>;

export const fullSnapshotDataSchema = z.object({ snapshot: fullSnapshotSchema });
export const deltaSnapshotDataSchema = z.object({ snapshot: deltaSnapshotSchema });

const observedRequestSchema = z.object({
  method: z.string(),
  url: z.string(),
  status: z.number().optional(),
  error: z.string().optional(),
});

/** The requests the action started, and the errors the page threw meanwhile. */
const observedNetworkSchema = z.object({
  failed: z.array(observedRequestSchema).default([]),
  failedMore: z.number().default(0),
  pending: z.array(observedRequestSchema).default([]),
  pendingMore: z.number().default(0),
  pageErrors: z.array(z.string()).default([]),
});

export type ObservedNetwork = z.output<typeof observedNetworkSchema>;

/**
 * `data.observation` of an action run with `--observe`. Without a snapshot it
 * was skipped (a dialog) or failed (its selector is gone). A shape funny does
 * not know reads as no observation: the action itself was done, so its answer
 * must not become an error that makes the agent repeat it.
 */
export const observedActionSchema = z.object({
  observation: z
    .object({
      snapshot: deltaSnapshotSchema.optional(),
      network: observedNetworkSchema.optional(),
    })
    .optional()
    .catch(undefined),
});

export type ActionObservation = NonNullable<z.output<typeof observedActionSchema>['observation']>;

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
