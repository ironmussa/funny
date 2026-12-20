// ── Artifacts (openspec form-artifacts) ────────────────────────
// Re-exported from `../schema.sqlite.js`.
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const artifacts = sqliteTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    /** A label for filtering, not an owner: the project may be gone. */
    projectId: text('project_id'),
    /** The thread whose agent made it. */
    threadId: text('thread_id'),
    type: text('type').notNull(),
    title: text('title').notNull(),
    /** JSON, validated by the type's content schema. */
    content: text('content').notNull(),
    createdAt: text('created_at').notNull(),
    /** Bumped by each accepted edit of a board (compare-and-set); 1 for a form. */
    version: integer('version').notNull().default(1),
    /** JSON summary of the edit that made `version`, for the canvas to animate. */
    lastEdit: text('last_edit'),
  },
  (t) => [index('idx_artifacts_user_created').on(t.userId, t.createdAt)],
);

// fallow-ignore-next-line code-duplication
export const artifactLinks = sqliteTable(
  'artifact_links',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label'),
    createdAt: text('created_at').notNull(),
    openedAt: text('opened_at'),
    submittedAt: text('submitted_at'),
    revokedAt: text('revoked_at'),
  },
  (t) => [index('idx_artifact_links_artifact').on(t.artifactId)],
);

// fallow-ignore-next-line code-duplication
export const artifactAnswers = sqliteTable(
  'artifact_answers',
  {
    linkId: text('link_id')
      .notNull()
      .references(() => artifactLinks.id, { onDelete: 'cascade' }),
    questionId: text('question_id').notNull(),
    answer: text('answer').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.questionId] })],
);

// ── Review Walkthroughs ────────────────────────────────────────
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const reviewWalkthroughs = sqliteTable(
  'review_walkthroughs',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id').notNull().unique(),
    projectId: text('project_id'),
    userId: text('user_id').notNull(),
    title: text('title').notNull(),
    version: integer('version').notNull().default(1),
    /** JSON `WalkthroughDocument`. */
    document: text('document').notNull(),
    /** JSON `WalkthroughProgress`. */
    progress: text('progress').notNull().default('{"checkedStepIds":[],"checkedFiles":[]}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('idx_review_walkthroughs_user').on(t.userId, t.updatedAt)],
);
