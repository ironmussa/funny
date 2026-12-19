/**
 * Artifacts (openspec form-artifacts): what a member makes in funny and hands
 * to someone else. The first type is a form, made from a questionnaire's
 * Markdown and answered through per-respondent links by people with no account.
 *
 * An artifact belongs to the user who made it: every owner function takes that
 * user's id and answers `not-found` for anyone else's artifact. A link's token
 * is shown once, when the link is made; only its SHA-256 hash is stored. The
 * public functions take a token and nothing else.
 */

import { createHash, randomBytes } from 'node:crypto';

import {
  ARTIFACT_MAX_LINKS,
  FORM_MAX_ANSWER_LENGTH,
  PUBLIC_FORM_PATH_PREFIX,
  formContentSchema,
  formQuestions,
  sanitizeFormAnswer,
  type ArtifactDetail,
  type ArtifactInfo,
  type ArtifactLinkInfo,
  type CreatedArtifact,
  type CreatedArtifactLink,
  type FormContent,
  type PublicForm,
  type PublicFormSaved,
} from '@funny/shared/contracts/artifacts';
import {
  describeQuestionnaireParseError,
  parseQuestionnaireMarkdown,
  renderAnsweredQuestionnaire,
} from '@funny/shared/contracts/questionnaire-markdown';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db, withDatabaseTransaction } from '../../db/index.js';
import { artifactAnswers, artifactLinks, artifacts } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { authorizer } from '../../lib/server-authorizer.js';

export type ArtifactError =
  /** No such artifact, link or project for this caller. */
  | { kind: 'not-found'; message: string }
  /** The input cannot be made into an artifact, or names something the form lacks. */
  | { kind: 'invalid'; message: string }
  /** A limit of the artifact was reached. */
  | { kind: 'limit'; message: string }
  /** A board changed under the write more than once (compare-and-set lost twice). */
  | { kind: 'conflict'; message: string }
  | { kind: 'storage'; message: string };

type ArtifactRow = typeof artifacts.$inferSelect;
type LinkRow = typeof artifactLinks.$inferSelect;

export interface ArtifactDeps {
  /** Whether a user may put an artifact under a project. */
  canViewProject: (userId: string, projectId: string) => Promise<boolean>;
  now: () => Date;
}

const defaultDeps: ArtifactDeps = {
  canViewProject: (userId, projectId) => authorizer.authorize(userId, 'project', projectId, 'view'),
  now: () => new Date(),
};

const notFound = (what = 'Artifact'): ArtifactError => ({
  kind: 'not-found',
  message: `${what} not found`,
});
const stored = <T>(work: Promise<T>) =>
  ResultAsync.fromPromise(work, (error): ArtifactError => ({
    kind: 'storage',
    message: errorMessage(error),
  }));

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function newLink(artifactId: string, label: string | undefined, now: Date) {
  const token = randomBytes(32).toString('base64url');
  const row: LinkRow = {
    id: nanoid(),
    artifactId,
    tokenHash: hashToken(token),
    label: label ?? null,
    createdAt: now.toISOString(),
    openedAt: null,
    submittedAt: null,
    revokedAt: null,
  };
  return { row, path: `${PUBLIC_FORM_PATH_PREFIX}${token}` };
}

const toLinkInfo = (row: LinkRow, answered: number): ArtifactLinkInfo => ({
  id: row.id,
  label: row.label ?? undefined,
  createdAt: row.createdAt,
  revokedAt: row.revokedAt ?? undefined,
  openedAt: row.openedAt ?? undefined,
  submittedAt: row.submittedAt ?? undefined,
  answered,
});

/** Boards have no form content, links or answers (openspec board-artifacts). */
const notAForm = (): ArtifactError => ({
  kind: 'invalid',
  message: 'A board has no links or answers; open it from its thread',
});

function contentOf(row: ArtifactRow): ResultAsync<FormContent, ArtifactError> {
  if (row.type !== 'form') return errAsync(notAForm());
  const parsed = parseStoredJson(formContentSchema, row.content, `artifact ${row.id}`);
  return parsed.ok ? okAsync(parsed.value) : errAsync({ kind: 'storage', message: parsed.error });
}

const boardInfo = (row: ArtifactRow): ArtifactInfo => ({
  id: row.id,
  type: 'board',
  title: row.title,
  projectId: row.projectId ?? undefined,
  threadId: row.threadId ?? undefined,
  createdAt: row.createdAt,
  questionCount: 0,
  version: row.version,
  links: [],
});

/** Any artifact as listed: a board without parsing its document, a form with its question count. */
function infoOf(
  row: ArtifactRow,
  links: ArtifactLinkInfo[],
): ResultAsync<ArtifactInfo, ArtifactError> {
  if (row.type === 'board') return okAsync(boardInfo(row));
  return contentOf(row).map((content) => toInfo(row, content, links));
}

const toInfo = (
  row: ArtifactRow,
  content: FormContent,
  links: ArtifactLinkInfo[],
): ArtifactInfo => ({
  id: row.id,
  type: 'form',
  title: row.title,
  projectId: row.projectId ?? undefined,
  threadId: row.threadId ?? undefined,
  createdAt: row.createdAt,
  questionCount: formQuestions(content).length,
  links,
});

/** The links of some artifacts with how many answers each holds, oldest first. */
async function linksOf(artifactIds: string[]): Promise<Map<string, ArtifactLinkInfo[]>> {
  const byArtifact = new Map<string, ArtifactLinkInfo[]>();
  if (artifactIds.length === 0) return byArtifact;
  const rows = await db
    .select()
    .from(artifactLinks)
    .where(inArray(artifactLinks.artifactId, artifactIds))
    .orderBy(artifactLinks.createdAt);
  const counts = new Map<string, number>();
  if (rows.length > 0) {
    const counted = await db
      .select({ linkId: artifactAnswers.linkId, answered: count() })
      .from(artifactAnswers)
      .where(
        inArray(
          artifactAnswers.linkId,
          rows.map((row) => row.id),
        ),
      )
      .groupBy(artifactAnswers.linkId);
    for (const row of counted) counts.set(row.linkId, Number(row.answered));
  }
  for (const row of rows) {
    const list = byArtifact.get(row.artifactId) ?? [];
    list.push(toLinkInfo(row, counts.get(row.id) ?? 0));
    byArtifact.set(row.artifactId, list);
  }
  return byArtifact;
}

async function answersOf(linkId: string): Promise<Record<string, string>> {
  const rows = await db.select().from(artifactAnswers).where(eq(artifactAnswers.linkId, linkId));
  return Object.fromEntries(rows.map((row) => [row.questionId, row.answer]));
}

function ownedArtifact(userId: string, id: string): ResultAsync<ArtifactRow, ArtifactError> {
  return stored(
    db
      .select()
      .from(artifacts)
      .where(and(eq(artifacts.id, id), eq(artifacts.userId, userId))),
  ).andThen(([row]) => (row ? okAsync(row) : errAsync(notFound())));
}

export interface CreateFormArtifactInput {
  userId: string;
  /** A questionnaire in the `to-questionnaire` layout. */
  markdown: string;
  projectId?: string;
  /** The thread whose agent asked, when one did. */
  threadId?: string;
  linkLabel?: string;
}

export function createArtifactService(overrides: Partial<ArtifactDeps> = {}) {
  const deps = { ...defaultDeps, ...overrides };

  function createForm(input: CreateFormArtifactInput): ResultAsync<CreatedArtifact, ArtifactError> {
    const parsed = parseQuestionnaireMarkdown(input.markdown);
    if (parsed.isErr()) {
      return errAsync({ kind: 'invalid', message: describeQuestionnaireParseError(parsed.error) });
    }
    const content = parsed.value;
    const projectId = input.projectId;
    const visible = projectId
      ? stored(deps.canViewProject(input.userId, projectId))
      : okAsync<boolean, ArtifactError>(true);
    return visible.andThen((allowed) => {
      if (!allowed) return errAsync(notFound('Project'));
      const now = deps.now();
      const row: ArtifactRow = {
        id: nanoid(),
        userId: input.userId,
        projectId: projectId ?? null,
        threadId: input.threadId ?? null,
        type: 'form',
        title: content.title,
        content: JSON.stringify(content),
        createdAt: now.toISOString(),
        version: 1,
        lastEdit: null,
      };
      const link = newLink(row.id, input.linkLabel, now);
      return stored(
        withDatabaseTransaction(async () => {
          await db.insert(artifacts).values(row);
          await db.insert(artifactLinks).values(link.row);
        }),
      ).map((): CreatedArtifact => {
        audit({
          action: 'artifact.created',
          actorId: input.userId,
          detail: `Form artifact "${row.title}" created`,
          meta: {
            artifactId: row.id,
            projectId: row.projectId,
            threadId: row.threadId,
            questions: formQuestions(content).length,
          },
        });
        const info = toLinkInfo(link.row, 0);
        return { artifact: toInfo(row, content, [info]), link: { link: info, path: link.path } };
      });
    });
  }

  function list(userId: string, projectId?: string): ResultAsync<ArtifactInfo[], ArtifactError> {
    const mine = eq(artifacts.userId, userId);
    return stored(
      (async () => {
        const rows = await db
          .select()
          .from(artifacts)
          .where(projectId ? and(mine, eq(artifacts.projectId, projectId)) : mine)
          .orderBy(desc(artifacts.createdAt));
        return { rows, links: await linksOf(rows.map((row) => row.id)) };
      })(),
    ).andThen(({ rows, links }) =>
      ResultAsync.combine(rows.map((row) => infoOf(row, links.get(row.id) ?? []))),
    );
  }

  function get(userId: string, id: string): ResultAsync<ArtifactDetail, ArtifactError> {
    return ownedArtifact(userId, id).andThen((row) =>
      contentOf(row).andThen((content) =>
        stored(
          (async () => {
            const links = (await linksOf([row.id])).get(row.id) ?? [];
            const responses = await Promise.all(
              links.map(async (link) => ({ linkId: link.id, answers: await answersOf(link.id) })),
            );
            return { ...toInfo(row, content, links), content, responses };
          })(),
        ),
      ),
    );
  }

  function remove(userId: string, id: string): ResultAsync<void, ArtifactError> {
    return ownedArtifact(userId, id).andThen((row) =>
      // Links and answers go with it (ON DELETE CASCADE).
      stored(db.delete(artifacts).where(eq(artifacts.id, row.id))).map(() => {
        audit({ action: 'artifact.deleted', actorId: userId, meta: { artifactId: row.id } });
      }),
    );
  }

  function createLink(
    userId: string,
    id: string,
    label?: string,
  ): ResultAsync<CreatedArtifactLink, ArtifactError> {
    return ownedArtifact(userId, id).andThen((row) =>
      (row.type === 'form'
        ? stored(
            db
              .select({ links: count() })
              .from(artifactLinks)
              .where(eq(artifactLinks.artifactId, id)),
          )
        : errAsync<{ links: number }[], ArtifactError>(notAForm())
      ).andThen(([counted]) => {
        if (Number(counted?.links ?? 0) >= ARTIFACT_MAX_LINKS) {
          return errAsync<CreatedArtifactLink, ArtifactError>({
            kind: 'limit',
            message: `An artifact has at most ${ARTIFACT_MAX_LINKS} links`,
          });
        }
        const link = newLink(row.id, label, deps.now());
        return stored(db.insert(artifactLinks).values(link.row)).map(() => {
          audit({
            action: 'artifact.link_created',
            actorId: userId,
            meta: { artifactId: row.id, linkId: link.row.id },
          });
          return { link: toLinkInfo(link.row, 0), path: link.path };
        });
      }),
    );
  }

  /** Revoke a link once: a link that is already revoked is not found. */
  function revokeLink(
    userId: string,
    id: string,
    linkId: string,
  ): ResultAsync<void, ArtifactError> {
    return ownedArtifact(userId, id).andThen((row) =>
      stored(
        db
          .update(artifactLinks)
          .set({ revokedAt: deps.now().toISOString() })
          .where(
            and(
              eq(artifactLinks.id, linkId),
              eq(artifactLinks.artifactId, row.id),
              isNull(artifactLinks.revokedAt),
            ),
          )
          .returning({ id: artifactLinks.id }),
      ).andThen((rows) => {
        if (rows.length === 0) return errAsync<void, ArtifactError>(notFound('Link'));
        audit({
          action: 'artifact.link_revoked',
          actorId: userId,
          meta: { artifactId: row.id, linkId },
        });
        return okAsync<void, ArtifactError>(undefined);
      }),
    );
  }

  /** One link's answers as the questionnaire's Markdown, stubs filled in. */
  function answersMarkdown(
    userId: string,
    id: string,
    linkId: string,
  ): ResultAsync<string, ArtifactError> {
    return get(userId, id).andThen((detail) => {
      const response = detail.responses.find((entry) => entry.linkId === linkId);
      return response
        ? okAsync<string, ArtifactError>(
            renderAnsweredQuestionnaire(detail.content, response.answers),
          )
        : errAsync<string, ArtifactError>(notFound('Link'));
    });
  }

  return { createForm, list, get, remove, createLink, revokeLink, answersMarkdown };
}

/** What a respondent does with a link's token: the only credential these take. */
export function createPublicFormService(overrides: Partial<ArtifactDeps> = {}) {
  const deps = { ...defaultDeps, ...overrides };

  /** The open link a token names, with its artifact. Revoked and unknown are the same. */
  function linkByToken(
    token: string,
  ): ResultAsync<{ link: LinkRow; content: FormContent }, ArtifactError> {
    return stored(
      db
        .select({ link: artifactLinks, artifact: artifacts })
        .from(artifactLinks)
        .innerJoin(artifacts, eq(artifacts.id, artifactLinks.artifactId))
        .where(and(eq(artifactLinks.tokenHash, hashToken(token)), isNull(artifactLinks.revokedAt))),
    ).andThen(([found]) => {
      if (!found) return errAsync(notFound('Form'));
      return contentOf(found.artifact).map((content) => ({ link: found.link, content }));
    });
  }

  function openForm(token: string): ResultAsync<PublicForm, ArtifactError> {
    return linkByToken(token).andThen(({ link, content }) =>
      stored(
        (async (): Promise<PublicForm> => {
          if (!link.openedAt) {
            await db
              .update(artifactLinks)
              .set({ openedAt: deps.now().toISOString() })
              .where(and(eq(artifactLinks.id, link.id), isNull(artifactLinks.openedAt)));
          }
          return {
            content,
            answers: await answersOf(link.id),
            submittedAt: link.submittedAt ?? undefined,
          };
        })(),
      ),
    );
  }

  /** Save one answer; an empty one removes what was saved. */
  function saveAnswer(
    token: string,
    questionId: string,
    written: string,
  ): ResultAsync<PublicFormSaved, ArtifactError> {
    // Stored without invisible and control characters (`sanitizeFormAnswer`).
    const answer = sanitizeFormAnswer(written);
    if (answer.length > FORM_MAX_ANSWER_LENGTH) {
      return errAsync({
        kind: 'invalid',
        message: `An answer has at most ${FORM_MAX_ANSWER_LENGTH} characters`,
      });
    }
    return linkByToken(token).andThen(({ link, content }) => {
      if (!formQuestions(content).some((question) => question.id === questionId)) {
        return errAsync<PublicFormSaved, ArtifactError>({
          kind: 'invalid',
          message: 'The form has no such question',
        });
      }
      const key = and(
        eq(artifactAnswers.linkId, link.id),
        eq(artifactAnswers.questionId, questionId),
      );
      const updatedAt = deps.now().toISOString();
      const write =
        answer.trim() === ''
          ? db.delete(artifactAnswers).where(key)
          : db
              .insert(artifactAnswers)
              .values({ linkId: link.id, questionId, answer, updatedAt })
              .onConflictDoUpdate({
                target: [artifactAnswers.linkId, artifactAnswers.questionId],
                set: { answer, updatedAt },
              });
      return stored(
        (async (): Promise<PublicFormSaved> => {
          await write;
          const [counted] = await db
            .select({ answered: count() })
            .from(artifactAnswers)
            .where(eq(artifactAnswers.linkId, link.id));
          return { ok: true, answered: Number(counted?.answered ?? 0) };
        })(),
      );
    });
  }

  /** Record that the respondent is done. The first time is the one kept. */
  function submitForm(token: string): ResultAsync<{ submittedAt: string }, ArtifactError> {
    return linkByToken(token).andThen(({ link }) => {
      if (link.submittedAt) return okAsync({ submittedAt: link.submittedAt });
      const submittedAt = deps.now().toISOString();
      return stored(
        db
          .update(artifactLinks)
          .set({ submittedAt })
          .where(
            and(
              eq(artifactLinks.id, link.id),
              isNull(artifactLinks.submittedAt),
              isNull(artifactLinks.revokedAt),
            ),
          ),
      ).map(() => ({ submittedAt }));
    });
  }

  return { openForm, saveAnswer, submitForm };
}

export type ArtifactService = ReturnType<typeof createArtifactService> &
  ReturnType<typeof createPublicFormService>;
