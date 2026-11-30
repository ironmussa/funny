/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: value-object
 * @domain layer: infrastructure
 *
 * The parts of agent-desktop's JSON output funny reads, as zod schemas: the
 * envelope every command prints and the `data` of the commands the tools run.
 * Parsed at the CLI boundary (desktop-cli.ts); unknown fields are dropped.
 */

import { z } from 'zod';

export const envelopeErrorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  suggestion: z.string().optional(),
  disposition: z
    .object({ delivery: z.string().optional(), retry: z.string().optional() })
    .optional(),
});

export type EnvelopeError = z.infer<typeof envelopeErrorSchema>;

export const envelopeSchema = z.object({
  version: z.string().optional(),
  ok: z.boolean(),
  command: z.string().optional(),
  data: z.unknown().optional(),
  error: envelopeErrorSchema.nullish(),
});

export type DesktopEnvelope = z.infer<typeof envelopeSchema>;

export interface DesktopNode {
  role?: string;
  name?: string | null;
  value?: string | null;
  ref_id?: string;
  states?: string[];
  available_actions?: string[];
  children?: DesktopNode[];
  children_count?: number;
}

export const desktopNodeSchema: z.ZodType<DesktopNode> = z.lazy(() =>
  z.object({
    role: z.string().optional(),
    name: z.string().nullish(),
    value: z.string().nullish(),
    ref_id: z.string().optional(),
    states: z.array(z.string()).optional(),
    available_actions: z.array(z.string()).optional(),
    children: z.array(desktopNodeSchema).optional(),
    children_count: z.number().optional(),
  }),
);

export const statusDataSchema = z.object({
  platform: z.string().optional(),
  version: z.string().optional(),
  permissions: z.record(z.string(), z.object({ state: z.string().optional() })).optional(),
  supported_surfaces: z.array(z.string()).optional(),
});

export const listAppsDataSchema = z.object({
  apps: z.array(
    z.object({
      name: z.string().optional(),
      pid: z.number().optional(),
      bundle_id: z.string().optional(),
      presentation: z.string().optional(),
    }),
  ),
});

const windowSchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  app_name: z.string().optional(),
  is_focused: z.boolean().optional(),
  minimized: z.boolean().optional(),
});

/** `list-windows` answers a bare array (CLI 1.0.x) or `{ windows }`. */
export const listWindowsDataSchema = z.union([
  z.array(windowSchema),
  z.object({ windows: z.array(windowSchema) }).transform((d) => d.windows),
]);

export const snapshotDataSchema = z.object({
  snapshot_id: z.string().optional(),
  app: z.string().optional(),
  complete: z.boolean().optional(),
  window: z.object({ title: z.string().optional() }).optional(),
  tree: desktopNodeSchema.optional(),
});

export const actionDataSchema = z.object({
  disposition: z.object({ delivery: z.string().optional() }).optional(),
});

/** Commands whose `data` funny does not read. */
export const anyDataSchema = z.unknown();
