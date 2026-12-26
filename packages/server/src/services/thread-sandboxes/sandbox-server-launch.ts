/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Starting a thread in its owner's SANDBOX for work the server starts itself (a
 * factory step, an automation's run): the same launcher as `POST /api/threads`
 * with `runtime: 'sandbox'`, on the owner's own sandbox for the project. The
 * thread exists at once (`setting_up`) and its agent starts once the sandbox is
 * ready. A refusal (no sandbox configured, no public URL, …) is the caller's
 * error, with the launcher's message.
 */

import { withToolOverride } from '@funny/shared/tool-policy';
import { err, ok, type Result } from 'neverthrow';

import type { CreationPayload } from '../../modules/threads/index.js';
import type { BrowserEvent } from '../runner-ports.js';
import type { RunnerPorts, StartedThread, StartThreadError } from '../runner-thread-launcher.js';
import { sandboxThreadLauncherFor } from './sandbox-thread-wiring.js';

export function sandboxServerLauncher(
  ports: RunnerPorts,
  browserEvents?: { toUser(userId: string, event: BrowserEvent): void },
) {
  return async (
    userId: string,
    body: CreationPayload,
  ): Promise<Result<StartedThread, StartThreadError>> => {
    const launcher = sandboxThreadLauncherFor({
      runnerRequests: ports.requests,
      runnerPresence: ports.presence,
      browserEvents,
    });
    // The creator's tool lists reach the sandbox runner as `toolOverride`.
    const created = await launcher.create(userId, withToolOverride(body));
    if (created.isErr()) {
      return err({
        kind: 'runner-error',
        status: created.error.status,
        message: created.error.message,
      });
    }
    // SAFETY: the sandbox launcher answers its loadThread(threadId), the stored threads row (which has an id) or none.
    const thread = created.value.thread as { id?: string } | null;
    return ok({ thread, threadId: thread?.id, runnerId: 'sandbox' });
  };
}
