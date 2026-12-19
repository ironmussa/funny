/**
 * Artifacts (openspec form-artifacts): the caller's own artifacts, their links
 * and the answers people gave through them. Answering a form is not here: a
 * respondent has no session (`/api/public/forms/:token`).
 */

import {
  artifactIdBody,
  createArtifactLinkBody,
  createFormArtifactBody,
  listArtifactsQuery,
  revokeArtifactLinkBody,
} from '@funny/shared/contracts/artifacts';

import { unwrap } from '../failure.js';
import { protectedProcedure, router } from '../trpc.js';

export const artifactsRouter = router({
  list: protectedProcedure
    .input(listArtifactsQuery)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.artifacts.list(ctx.userId, input.projectId)),
    ),
  get: protectedProcedure
    .input(artifactIdBody)
    .query(async ({ ctx, input }) => unwrap(await ctx.ports.artifacts.get(ctx.userId, input.id))),
  createForm: protectedProcedure
    .input(createFormArtifactBody)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.artifacts.createForm(ctx.userId, input)),
    ),
  remove: protectedProcedure
    .input(artifactIdBody)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.artifacts.remove(ctx.userId, input.id)),
    ),
  createLink: protectedProcedure
    .input(createArtifactLinkBody)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.artifacts.createLink(ctx.userId, input.id, input.label)),
    ),
  revokeLink: protectedProcedure
    .input(revokeArtifactLinkBody)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.artifacts.revokeLink(ctx.userId, input.id, input.linkId)),
    ),
  /** A board, for its owner or a viewer of its thread (board-artifacts). */
  board: protectedProcedure
    .input(artifactIdBody)
    .query(async ({ ctx, input }) => unwrap(await ctx.ports.artifacts.board(ctx.userId, input.id))),
  answersMarkdown: protectedProcedure
    .input(revokeArtifactLinkBody)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.artifacts.answersMarkdown(ctx.userId, input.id, input.linkId)),
    ),
});
