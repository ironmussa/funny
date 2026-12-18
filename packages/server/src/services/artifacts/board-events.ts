/**
 * Where a board's news goes (openspec board-artifacts): a `board:created`
 * event in its thread's timeline, where the conversation shows the board's
 * card, and an `artifact:board_updated` notice per version. Both reach the
 * thread's owner (their `user:` room) and its sharees (the thread's stream
 * room, which only viewers that passed the view check have joined).
 */

import type { BoardArtifact } from '@funny/shared/contracts/artifacts';
import {
  BOARD_CREATED_EVENT,
  type BoardCreatedEventData,
} from '@funny/shared/contracts/board-created';

import type { BrowserEvent } from '../runner-ports.js';
import { saveThreadEvent } from '../thread-event-repository.js';
import type { BoardEvents } from './board-service.js';

const BOARD_UPDATED_EVENT = 'artifact:board_updated';

export interface BoardRelay {
  toUser(userId: string, event: BrowserEvent): void;
  toThreadStream(threadId: string, event: BrowserEvent): void;
}

export function createBoardEvents(relay: BoardRelay): BoardEvents {
  const toViewers = (threadId: string, ownerId: string, event: BrowserEvent) => {
    relay.toUser(ownerId, event);
    relay.toThreadStream(threadId, event);
  };
  return {
    async created(board: BoardArtifact, ownerId: string) {
      if (!board.threadId) return;
      const data: BoardCreatedEventData = { artifactId: board.id, title: board.title };
      const id = crypto.randomUUID();
      await saveThreadEvent(board.threadId, BOARD_CREATED_EVENT, { ...data }, id);
      toViewers(board.threadId, ownerId, {
        type: 'thread:event',
        threadId: board.threadId,
        data: {
          event: {
            id,
            threadId: board.threadId,
            type: BOARD_CREATED_EVENT,
            data: JSON.stringify(data),
            createdAt: board.createdAt,
          },
        },
      });
    },
    updated(board: BoardArtifact, ownerId: string) {
      if (!board.threadId) return;
      toViewers(board.threadId, ownerId, {
        type: BOARD_UPDATED_EVENT,
        threadId: board.threadId,
        data: { artifactId: board.id, version: board.version },
      });
    },
  };
}
