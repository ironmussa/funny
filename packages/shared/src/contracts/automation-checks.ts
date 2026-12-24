/**
 * What the server and a runner say about an automation's check
 * (`/api/projects/:id/automation-checks`, openspec repo-automations, D2-D3).
 * The body that starts one is `automationCheck`.
 */

import { z } from 'zod';

/** A check with more findings, or more output, is a failed check. */
export const MAX_CHECK_FINDINGS = 5_000;
export const MAX_CHECK_OUTPUT_BYTES = 5 * 1024 * 1024;

/** How long a runner may take to prepare the checkout, before the command's own time. */
export const CHECK_PREPARATION_MINUTES = 15;

const checkResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    /** The commit it ran on, and the branch whose head that was. */
    commit: z.string(),
    branch: z.string(),
    /** One finding per line. */
    lines: z.array(z.string()).max(MAX_CHECK_FINDINGS),
  }),
  z.object({ ok: z.literal(false), reason: z.string() }),
]);

export type CheckResult = z.output<typeof checkResult>;

export const checkStarted = z.object({ jobId: z.string().min(1) });

export const checkJobAnswer = z.discriminatedUnion('state', [
  z.object({ state: z.literal('running') }),
  z.object({ state: z.literal('done'), result: checkResult }),
]);

export type CheckJobAnswer = z.output<typeof checkJobAnswer>;
