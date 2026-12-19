import type { CreateFormArtifactBody } from '@funny/shared/contracts/artifacts';

import { trpc, trpcCall } from './_trpc';

export type {
  ArtifactDetail,
  ArtifactInfo,
  ArtifactLinkInfo,
  BoardArtifact,
  CreatedArtifact,
  CreatedArtifactLink,
} from '@funny/shared/contracts/artifacts';

const procedures = trpc.artifacts;

/** The caller's artifacts (form-artifacts): forms, their links and the answers. */
export const artifactsApi = {
  listArtifacts: () => trpcCall(() => procedures.list.query({})),
  getArtifact: (id: string) => trpcCall(() => procedures.get.query({ id })),
  /** The answer's link path is the only time the link is available. */
  createFormArtifact: (data: CreateFormArtifactBody) =>
    trpcCall(() => procedures.createForm.mutate(data)),
  removeArtifact: (id: string) => trpcCall(() => procedures.remove.mutate({ id })),
  /** The answer's path is the only time the link is available. */
  createArtifactLink: (id: string, label?: string) =>
    trpcCall(() => procedures.createLink.mutate({ id, label })),
  revokeArtifactLink: (id: string, linkId: string) =>
    trpcCall(() => procedures.revokeLink.mutate({ id, linkId })),
  artifactAnswersMarkdown: (id: string, linkId: string) =>
    trpcCall(() => procedures.answersMarkdown.query({ id, linkId })),
  /** A board (board-artifacts), for its owner or a viewer of its thread. */
  getBoard: (id: string) => trpcCall(() => procedures.board.query({ id })),
};
