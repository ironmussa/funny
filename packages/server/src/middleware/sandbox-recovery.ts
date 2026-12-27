/**
 * A follow-up on a sandbox thread whose machine is gone (thread-sandboxes): the
 * message opens a new sandbox with the last copy of the thread's work and
 * starts the agent there, instead of failing at a runner that no longer exists.
 *
 * Only the thread's OWNER opens a machine: it runs on their provider account.
 * A steer sharee is told who can. Everything else reaches the runner as usual;
 * a sandbox that turns out to be gone only then (its wake or its runner failed)
 * is recovered with the same message.
 *
 * A sandbox that sleeps while its connection has no machine free keeps the
 * owner's message and gets it when it wakes (factory-sandbox-capacity).
 */

import type { Context, Next } from 'hono';

import type { ServerEnv } from '../lib/types.js';
import type {
  SandboxRetryPayload,
  createSandboxThreadLauncher,
} from '../services/thread-sandboxes/sandbox-thread.js';

type Launcher = Pick<ReturnType<typeof createSandboxThreadLauncher>, 'recover' | 'leaveMessage'>;

export interface SandboxRecoveryDeps {
  isLost(threadId: string): Promise<boolean>;
  launcherFor(env: ServerEnv['Bindings']): Launcher;
}

/** The runner could not be reached (`proxy.ts`), the only answer worth a second look. */
const RUNNER_UNREACHABLE = 502;

export function createSandboxRecovery(deps: SandboxRecoveryDeps) {
  async function recover(c: Context<ServerEnv>, threadId: string, ownerId: string) {
    if (c.get('userId') !== ownerId) {
      const message =
        "This thread's sandbox is gone. Its owner has to send a message to open a new one.";
      return c.json({ error: message, code: 'sandbox-lost', friendlyMessage: message }, 409);
    }
    // The launcher checks the body; `refuseForgedThreadMessage` ran before.
    const body = await c.req.json<SandboxRetryPayload>().catch(() => ({ content: '' }));
    const result = await deps.launcherFor(c.env ?? {}).recover(ownerId, threadId, body);
    if (result.isOk()) return c.json({ ok: true }, 202);
    const { message, code, status } = result.error;
    return c.json({ error: message, code, friendlyMessage: message }, status);
  }

  /** The message could not be sent: keep it with a sandbox that waits, or replace a lost one. */
  async function afterUnreachable(c: Context<ServerEnv>, threadId: string, ownerId: string) {
    if (!c.get('sandboxWaits')) {
      return (await deps.isLost(threadId)) ? recover(c, threadId, ownerId) : null;
    }
    // A sharee's message is not kept: it would run later, unseen, on the owner's account.
    if (c.get('userId') !== ownerId) return null;
    const body = await c.req.json<SandboxRetryPayload>().catch(() => ({ content: '' }));
    const left = await deps.launcherFor(c.env ?? {}).leaveMessage(ownerId, threadId, body);
    if (left.isOk()) return c.json({ ok: true, waiting: true }, 202);
    const { message, code, status } = left.error;
    return c.json({ error: message, code, friendlyMessage: message }, status);
  }

  return async function recoverLostSandbox(c: Context<ServerEnv>, next: Next) {
    const thread = c.get('thread');
    if (thread?.runtime !== 'sandbox') return next();
    // Before the agent ever ran, a failed setup has its own retry.
    const lost = await deps.isLost(thread.id);
    if (!lost) {
      await next();
      if (c.res.status !== RUNNER_UNREACHABLE) return;
      const recovered = await afterUnreachable(c, thread.id, thread.userId);
      if (!recovered) return;
      // Hono merges a second response into the first unless it is cleared.
      c.res = undefined;
      c.res = recovered;
      return;
    }
    return recover(c, thread.id, thread.userId);
  };
}
