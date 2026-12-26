/**
 * Public API of the server `threads` module (pilot: thread creation and fork).
 *
 * Entry points:
 *  - `composeCreateThread(env)` / `composeForkThread(env)` in
 *    `./composition.ts`: the way in to both use cases, with production wiring.
 *    The fork covers both the `fork` and `fork-and-rewind` variants. Only
 *    bootstrap/route code imports them.
 *  - This file: the types, authenticated ids and ownership proofs callers need.
 *
 * The use case factories in `application/` and the payload normalization in
 * `domain/` are internal.
 *
 * Layering (enforced by `scripts/fitness/check-module-boundaries.ts`):
 *  - `domain/`: pure types and rules. No I/O and no framework imports.
 *  - `application/`: the use case and its ports. It depends only on `domain/`.
 *  - `infrastructure/`: adapters over existing server services (runner
 *    resolution, signed forwarding, thread registry, routing cache).
 *  - Code outside the module imports only this file or `composition.ts`.
 *
 * Domain invariants:
 *  - A scratch target has no project and always runs in `local` mode. A project
 *    target needs a project reference.
 *  - The actor comes from authentication only. The runner is always the
 *    actor's own, and there is no cross-user fallback.
 *  - The `__default__` runner bypasses registration and routing cache.
 *  - The HTTP and runtime wire contracts are unchanged. The legacy permissive
 *    payload, including unknown fields, is forwarded as-is.
 *
 * Fork invariants:
 *  - The source thread is the one the owner middleware loaded for the actor;
 *    its runner is resolved through the actor-scoped project lookup only.
 *  - The fork request body is forwarded byte-for-byte, never parsed.
 *  - Registration is derived from the runner's response, never from the
 *    request, with `projectId` taken from the source and `isScratch`
 *    explicitly `false` (preserved legacy behavior).
 *  - The two variants differ only in where the new thread sits in the response
 *    (top-level vs `thread`) and in transport details owned by the adapters
 *    (runner path, error-message format).
 *
 * This is a command-side use case only. Thread list/detail queries stay in
 * `routes/threads.ts` and do not depend on this module. This is not full CQRS.
 */

export type { CreationPayload } from './domain/creation-target.js';
export { authenticatedUserId, authorizedThreadId } from './domain/ids.js';
export type { ForkThread } from './application/fork-thread.js';
export type { ActorContext, CreationIntent, ForkVariant, RunnerJson } from './application/ports.js';

export { withForkInputs, type OwnershipForkSource } from './domain/fork-input.js';
export { threadOwnedBy, type ThreadOwnedBy } from './domain/proofs/thread-owned-by.js';
