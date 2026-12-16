import { z } from 'zod';

import type {
  FunnyPostCreateCommand,
  FunnyPostCreateEntry,
  FunnyProjectConfig,
} from './types/funny-config.js';

export const funnyPortGroupSchema = z.object({
  name: z.string().min(1),
  basePort: z.number().int(),
  envVars: z.array(z.string()),
});

export const funnyProcessConfigSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  autoRestart: z.boolean().optional(),
  maxRestarts: z.number().int().positive().optional(),
  restartWindowSec: z.number().int().positive().optional(),
});

export const funnyAutomationConfigSchema = z.object({
  name: z.string().min(1),
  prompt: z.string().min(1),
  schedule: z.string().min(1),
  provider: z.string().optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
});

export const funnyPostCreateEntrySchema = z.union([
  z.string(),
  z.object({ cmd: z.string(), queue: z.string().optional() }),
]);

/**
 * Lenient: any number is accepted here and `resolveSetupSettings` falls back
 * to the default for one out of range, so a bad value never discards the file.
 */
export const funnySetupConfigSchema = z.object({
  concurrency: z.number().optional(),
  timeoutMs: z.number().optional(),
  retries: z.number().optional(),
  queues: z.record(z.string(), z.number()).optional(),
});

export const funnyProjectConfigSchema = z
  .object({
    envFiles: z.array(z.string()).optional(),
    portGroups: z.array(funnyPortGroupSchema).optional(),
    postCreate: z.array(funnyPostCreateEntrySchema).optional(),
    setup: funnySetupConfigSchema.optional(),
    processes: z.array(funnyProcessConfigSchema).optional(),
    automations: z.array(funnyAutomationConfigSchema).optional(),
    checkpointExclude: z.array(z.string()).optional(),
  })
  .passthrough();

export type ValidatedFunnyProjectConfig = z.infer<typeof funnyProjectConfigSchema>;

// Compile-time only: fails to type-check if the schema drifts from the contract.
// SAFETY: the empty object is never read; the expression exists only for its `satisfies` check.
void ({} as ValidatedFunnyProjectConfig satisfies FunnyProjectConfig);

/** A `postCreate` entry in one shape: `{ cmd, queue? }`. */
const normalizedPostCreateEntry = z.union([
  z.string().transform((cmd): FunnyPostCreateCommand => ({ cmd })),
  z.object({ cmd: z.string(), queue: z.string().optional() }),
]);

/** A `postCreate` entry as `{ cmd, queue? }`, whichever form it was written in. */
export function normalizePostCreateEntry(entry: FunnyPostCreateEntry): FunnyPostCreateCommand {
  return normalizedPostCreateEntry.parse(entry);
}

/** The command text of a `postCreate` entry. */
export function postCreateEntryCommand(entry: FunnyPostCreateEntry): string {
  return normalizePostCreateEntry(entry).cmd;
}

/** The queue a `postCreate` entry names, or undefined for the default `setup` queue. */
export function postCreateEntryQueue(entry: FunnyPostCreateEntry): string | undefined {
  return normalizePostCreateEntry(entry).queue;
}

/** `entry` with its command text replaced, keeping the queue it names. */
export function withPostCreateCommand(
  entry: FunnyPostCreateEntry,
  cmd: string,
): FunnyPostCreateEntry {
  const queue = postCreateEntryQueue(entry);
  return queue ? { cmd, queue } : cmd;
}
