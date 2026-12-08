/**
 * Artifacts for a thread's agent (openspec form-artifacts): what the runner's
 * `funny-artifact` command asks for over the data channel. The agent names a
 * thread; the server takes the owner and the project from that thread's row
 * and acts as the owner. Data scope already checked that the runner may serve
 * the thread's project; this adds that it is the owner's runner.
 */

import type { ArtifactLinkInfo } from '@funny/shared/contracts/artifacts';
import { errorMessage } from '@funny/shared/errors';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { threads } from '../../db/schema.js';
import { artifactService, type ArtifactError } from './index.js';

export interface ArtifactAgentContext {
  threadId: string;
  /** The owner of the runner that asked, from its authenticated connection. */
  runnerOwnerId: string | null;
}

/** One link's answers, as the questionnaire's Markdown. */
export interface ArtifactLinkAnswersMarkdown {
  linkId: string;
  label: string | null;
  answered: number;
  submitted: boolean;
  revoked: boolean;
  markdown: string;
}

export interface ArtifactAnswersForAgent {
  title: string;
  questionCount: number;
  links: ArtifactLinkAnswersMarkdown[];
}

const refused = (message: string): ArtifactError => ({ kind: 'not-found', message });

/** The facts of a thread that decide whether its agent may use artifacts. */
export interface ArtifactAgentThread {
  userId: string;
  readOnly: boolean;
  runtime: string;
}

/**
 * Why a thread's agent may not use artifacts, or null when it may. A thread of
 * another user reads as missing. A read-only thread and a sandbox thread get
 * no artifacts: neither should publish a page in the owner's name.
 */
export function artifactAgentRefusal(
  thread: ArtifactAgentThread | undefined,
  runnerOwnerId: string | null,
): string | null {
  if (!thread || !runnerOwnerId || thread.userId !== runnerOwnerId) return 'Thread not found.';
  if (thread.readOnly) return 'Artifacts are not available in a read-only thread.';
  if (thread.runtime === 'sandbox') return 'Artifacts are not available in a sandbox thread.';
  return null;
}

function authorizedThread(
  ctx: ArtifactAgentContext,
): ResultAsync<{ userId: string; projectId: string | null }, ArtifactError> {
  return ResultAsync.fromPromise(
    db
      .select({
        userId: threads.userId,
        projectId: threads.projectId,
        readOnly: threads.readOnly,
        runtime: threads.runtime,
      })
      .from(threads)
      .where(eq(threads.id, ctx.threadId)),
    (error): ArtifactError => ({ kind: 'storage', message: errorMessage(error) }),
  ).andThen(([row]) => {
    const refusal = artifactAgentRefusal(
      row && { userId: row.userId, readOnly: row.readOnly === 1, runtime: row.runtime },
      ctx.runnerOwnerId,
    );
    if (refusal || !row) return errAsync(refused(refusal ?? 'Thread not found.'));
    return okAsync({ userId: row.userId, projectId: row.projectId || null });
  });
}

const toLinkAnswers = (link: ArtifactLinkInfo, markdown: string): ArtifactLinkAnswersMarkdown => ({
  linkId: link.id,
  label: link.label ?? null,
  answered: link.answered,
  submitted: link.submittedAt !== undefined,
  revoked: link.revokedAt !== undefined,
  markdown,
});

export const artifactAgentTools = {
  /** Make a form from a questionnaire's Markdown, as the thread's owner, under its project. */
  createForm(ctx: ArtifactAgentContext, input: { markdown: string; linkLabel?: string }) {
    return authorizedThread(ctx).andThen((thread) =>
      artifactService()
        .createForm({
          userId: thread.userId,
          markdown: input.markdown,
          projectId: thread.projectId ?? undefined,
          threadId: ctx.threadId,
          linkLabel: input.linkLabel,
        })
        .map((created) => ({
          id: created.artifact.id,
          title: created.artifact.title,
          questionCount: created.artifact.questionCount,
          path: created.link.path,
        })),
    );
  },

  /** Every link's answers of one of the owner's artifacts, as answered Markdown. */
  answers(
    ctx: ArtifactAgentContext,
    artifactId: string,
  ): ResultAsync<ArtifactAnswersForAgent, ArtifactError> {
    return authorizedThread(ctx).andThen((thread) =>
      artifactService()
        .get(thread.userId, artifactId)
        .andThen((artifact) =>
          ResultAsync.combine(
            artifact.links.map((link) =>
              artifactService()
                .answersMarkdown(thread.userId, artifact.id, link.id)
                .map((markdown) => toLinkAnswers(link, markdown)),
            ),
          ).map((links) => ({
            title: artifact.title,
            questionCount: artifact.questionCount,
            links,
          })),
        ),
    );
  },
};
