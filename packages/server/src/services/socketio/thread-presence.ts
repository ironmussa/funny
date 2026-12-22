/**
 * Per-thread presence + live-stream subscription for thread-sharing.
 *
 * On `thread:open` the server validates view access, joins the viewer to the
 * thread's presence room (and, for sharees, the sharee-only stream room — the
 * owner already gets the stream via their `user:` room), and broadcasts
 * presence. Presence is awareness-shaped: each viewer is keyed by a
 * per-connection `clientId` (the socket id) → `{ user: { id, name, image } }`,
 * so it can later ride a Yjs awareness provider unchanged (design D8).
 */

import {
  PRESENCE_JOIN_EVENT,
  PRESENCE_LEAVE_EVENT,
  PRESENCE_SYNC_EVENT,
  THREAD_CLOSE_EVENT,
  THREAD_OPEN_EVENT,
  threadOpenSchema,
  type SocketIoArgument,
} from '@funny/shared/socket-events';
import type { Socket } from 'socket.io';

import { log } from '../../lib/logger.js';
import { threadPresenceRoom, threadStreamRoom } from '../browser-events.js';
import { isRateLimited } from '../socketio-rate-limit.js';
import { canUserViewThread, getUserDisplay, isThreadOwnedBy } from '../thread-access-check.js';

interface Viewer {
  clientId: string;
  user: { id: string; name: string; image: string | null };
}

/** threadId → (socketId → Viewer). Module-level live presence roster. */
const presenceByThread = new Map<string, Map<string, Viewer>>();
/**
 * threadId → its last presence revision, while it has viewers. Revisions come
 * from one counter for every thread, so a thread's revisions keep increasing
 * even after its entry is dropped (its last viewer left) and made again.
 */
const presenceRevisionByThread = new Map<string, bigint>();
let presenceRevisionCounter = 0n;

/** The thread's revision now: its last one, or (no viewers) the counter, never lower. */
function currentPresenceRevision(threadId: string): bigint {
  return presenceRevisionByThread.get(threadId) ?? presenceRevisionCounter;
}

function rosterFor(threadId: string): Viewer[] {
  return Array.from(presenceByThread.get(threadId)?.values() ?? []);
}

/** Test-only: clear the module-level presence roster between cases. */
export function resetPresenceForTests(): void {
  presenceByThread.clear();
  presenceRevisionByThread.clear();
  presenceRevisionCounter = 0n;
}

function advancePresenceRevision(threadId: string): bigint {
  presenceRevisionCounter += 1n;
  const revision = presenceRevisionCounter;
  // A thread nobody views keeps no entry; the counter stays above its last revision.
  if (presenceByThread.has(threadId)) presenceRevisionByThread.set(threadId, revision);
  else presenceRevisionByThread.delete(threadId);
  return revision;
}

/** Remove a socket from a thread's roster + rooms and announce the departure. */
export function closeThreadForSocket(socket: Socket, threadId: string): bigint {
  const roster = presenceByThread.get(threadId);
  if (!roster || !roster.has(socket.id)) return currentPresenceRevision(threadId);
  roster.delete(socket.id);
  if (roster.size === 0) presenceByThread.delete(threadId);

  socket.leave(threadPresenceRoom(threadId));
  socket.leave(threadStreamRoom(threadId));
  socket
    .to(threadPresenceRoom(threadId))
    .emit(PRESENCE_LEAVE_EVENT, { threadId, clientId: socket.id });

  // SAFETY: socket.data.openThreads is only ever assigned a Set<string> (the ??= in this file).
  const open = socket.data.openThreads as Set<string> | undefined;
  open?.delete(threadId);
  return advancePresenceRevision(threadId);
}

export async function openThreadForSocket(
  socket: Socket,
  userId: string,
  threadId: string,
): Promise<{ authorized: boolean; revision: bigint }> {
  if (!(await canUserViewThread(threadId, userId))) {
    log.warn('Rejected thread open — no view access', {
      namespace: 'socketio',
      userId,
      threadId,
    });
    return { authorized: false, revision: currentPresenceRevision(threadId) };
  }

  const openThreads: Set<string> = (socket.data.openThreads ??= new Set<string>());
  if (openThreads.has(threadId)) {
    return { authorized: true, revision: currentPresenceRevision(threadId) };
  }
  const display = (await getUserDisplay(userId)) ?? { id: userId, name: userId, image: null };
  const viewer: Viewer = { clientId: socket.id, user: display };

  socket.join(threadPresenceRoom(threadId));
  if (!(await isThreadOwnedBy(threadId, userId))) socket.join(threadStreamRoom(threadId));
  // A share revoked since the first check deleted its grant, and its eviction
  // may have run before this socket joined: with the rooms joined, ask again.
  if (!(await canUserViewThread(threadId, userId))) {
    socket.leave(threadPresenceRoom(threadId));
    socket.leave(threadStreamRoom(threadId));
    return { authorized: false, revision: currentPresenceRevision(threadId) };
  }

  let roster = presenceByThread.get(threadId);
  if (!roster) {
    roster = new Map();
    presenceByThread.set(threadId, roster);
  }
  socket.emit(PRESENCE_SYNC_EVENT, { threadId, viewers: rosterFor(threadId) });
  roster.set(socket.id, viewer);
  openThreads.add(threadId);
  socket.to(threadPresenceRoom(threadId)).emit(PRESENCE_JOIN_EVENT, { threadId, viewer });
  return { authorized: true, revision: advancePresenceRevision(threadId) };
}

export function setupThreadPresenceHandlers(socket: Socket, userId: string): void {
  const openThreads: Set<string> = (socket.data.openThreads ??= new Set<string>());

  socket.on(THREAD_OPEN_EVENT, async (raw: SocketIoArgument) => {
    if (isRateLimited(socket.id, 60, 10_000, THREAD_OPEN_EVENT)) return;
    const parsed = threadOpenSchema.safeParse(raw);
    if (!parsed.success) return;
    const { threadId } = parsed.data;

    await openThreadForSocket(socket, userId, threadId);
  });

  socket.on(THREAD_CLOSE_EVENT, (raw: SocketIoArgument) => {
    const parsed = threadOpenSchema.safeParse(raw);
    if (!parsed.success) return;
    closeThreadForSocket(socket, parsed.data.threadId);
  });

  socket.on('disconnect', () => {
    for (const threadId of Array.from(openThreads)) {
      closeThreadForSocket(socket, threadId);
    }
  });
}
