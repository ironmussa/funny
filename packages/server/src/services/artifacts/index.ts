import { relayToThreadStream, relayToUser } from '../browser-events.js';
import { createBoardEvents } from './board-events.js';
import { createBoardService, type BoardService } from './board-service.js';
import { createArtifactService, createPublicFormService, type ArtifactService } from './service.js';

export type { ArtifactError, ArtifactService } from './service.js';
export type { BoardService } from './board-service.js';

let service: ArtifactService | null = null;
let boards: BoardService | null = null;

/** The server's artifact service: the owner's operations and the public form's. */
export function artifactService(): ArtifactService {
  service ??= { ...createArtifactService(), ...createPublicFormService() };
  return service;
}

/** The server's board service (openspec board-artifacts). */
export function boardService(): BoardService {
  boards ??= createBoardService({
    events: createBoardEvents({ toUser: relayToUser, toThreadStream: relayToThreadStream }),
  });
  return boards;
}
