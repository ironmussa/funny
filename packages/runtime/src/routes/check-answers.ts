/** What the check routes of a project and of a thread answer about one of their jobs. */

import { notFound } from '@funny/shared/errors';
import type { Context } from 'hono';
import { err } from 'neverthrow';

import { cancelCheckJob, type CheckOwner, readCheckJob } from '../services/automation-checks.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resultToResponse } from '../utils/result-response.js';

const noSuchCheck = () => err(notFound('Check not found'));

/** Where the job the request names stands. */
export function answerCheck(c: Context<HonoEnv>, owner: CheckOwner): Response {
  const job = readCheckJob(owner, c.req.param('jobId') ?? '');
  return job ? c.json(job) : resultToResponse(c, noSuchCheck());
}

/** Stop the job the request names. */
export function answerCheckStop(c: Context<HonoEnv>, owner: CheckOwner): Response {
  return cancelCheckJob(owner, c.req.param('jobId') ?? '')
    ? c.json({ ok: true })
    : resultToResponse(c, noSuchCheck());
}
