/**
 * Artifacts (openspec form-artifacts): things a member makes in funny and hands
 * to someone else. The first type is `form`: a list of questions a person
 * without a funny account answers through a link.
 *
 * Browser-safe: zod schemas and types only.
 */

import { z } from 'zod';

/** The artifact types funny serves. Add a type here and its content schema below. */
export const ARTIFACT_TYPES = ['form', 'board'] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

// ── Limits ───────────────────────────────────────────────────────────────

/** The most questions one form holds. */
export const FORM_MAX_QUESTIONS = 500;
/** The longest answer to one question, in characters. */
export const FORM_MAX_ANSWER_LENGTH = 10_000;
/** The largest questionnaire source a form is made from, in characters. */
export const FORM_MAX_SOURCE_LENGTH = 400_000;
/** The most links one artifact has at a time, revoked ones included. */
export const ARTIFACT_MAX_LINKS = 50;
/** The largest body a public form request may send, in bytes. */
export const PUBLIC_FORM_BODY_MAX_BYTES = 64 * 1024;

// ── Form content ─────────────────────────────────────────────────────────

const shortText = z.string().trim().min(1).max(300);
const longText = z.string().trim().min(1).max(4000);

export const formQuestionSchema = z
  .object({
    /** Stable within the form: answers are stored by it. */
    id: z.string().regex(/^q\d{1,4}$/),
    text: z.string().trim().min(1).max(2000),
    /** One line on why the question is asked, shown as a hint. */
    why: longText.optional(),
  })
  .strict();

export const formSectionSchema = z
  .object({
    title: shortText,
    questions: z.array(formQuestionSchema).min(1),
  })
  .strict();

export const formContentSchema = z
  .object({
    title: shortText,
    purpose: longText.optional(),
    from: shortText.optional(),
    to: shortText.optional(),
    /** Where the answers go, as the questionnaire states it. */
    answersUse: longText.optional(),
    context: longText.optional(),
    howToAnswer: longText.optional(),
    sections: z.array(formSectionSchema).min(1),
  })
  .strict()
  .superRefine((content, ctx) => {
    const ids = content.sections.flatMap((section) => section.questions.map((q) => q.id));
    if (ids.length > FORM_MAX_QUESTIONS) {
      ctx.addIssue({
        code: 'custom',
        message: `A form holds at most ${FORM_MAX_QUESTIONS} questions`,
      });
    }
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', message: 'Question ids must be unique' });
    }
  });

export type FormQuestion = z.infer<typeof formQuestionSchema>;
export type FormSection = z.infer<typeof formSectionSchema>;
export type FormContent = z.infer<typeof formContentSchema>;

/** Every question of a form, in order. */
export function formQuestions(content: FormContent): FormQuestion[] {
  return content.sections.flatMap((section) => section.questions);
}

// ── Owner inputs (tRPC `artifacts`) ──────────────────────────────────────

const id = z.string().min(1).max(64);
const linkLabel = z.string().trim().min(1).max(120);

export const listArtifactsQuery = z.object({ projectId: id.optional() }).strict();

export const createFormArtifactBody = z
  .object({
    /** A questionnaire in the `to-questionnaire` Markdown layout. */
    markdown: z.string().min(1).max(FORM_MAX_SOURCE_LENGTH),
    projectId: id.optional(),
    /** Who the first link is for, as the owner names them. */
    linkLabel: linkLabel.optional(),
  })
  .strict();
export type CreateFormArtifactBody = z.input<typeof createFormArtifactBody>;

export const artifactIdBody = z.object({ id }).strict();

export const createArtifactLinkBody = z.object({ id, label: linkLabel.optional() }).strict();

export const revokeArtifactLinkBody = z.object({ id, linkId: id }).strict();

// ── Boards (openspec board-artifacts) ───────────────────────────────────

/**
 * The block kinds a board holds: the ones funny draws without the code or a
 * host resource. The server refuses any other kind; the agent's instructions
 * list exactly these.
 */
export const BOARD_BLOCK_TYPES = [
  'markdown',
  'code',
  'divider',
  'section',
  'callout',
  'sequence',
  'flow_diagram',
] as const;
export type BoardBlockType = (typeof BOARD_BLOCK_TYPES)[number];

/** The largest board document, as JSON. */
export const BOARD_MAX_DOCUMENT_BYTES = 512 * 1024;
/** The most versions (edits plus creation) one board reaches. */
export const BOARD_MAX_VERSIONS = 2000;
/** The longest board title. */
export const BOARD_MAX_TITLE_LENGTH = 200;

/**
 * What one version's edit did, as Whiteboard's canvas animates it: the edit's
 * kind, the element it landed on and the block that element belongs to.
 */
export interface BoardEditSummary {
  type: string;
  targetId: string;
  blockId: string;
  kind: string;
  unit?: string;
  linkId?: string;
  fields?: string[];
  units?: string[];
}

/** A board as its readers get it: the current version only. */
export interface BoardArtifact {
  id: string;
  /** The thread whose agent drew it. */
  threadId?: string;
  title: string;
  version: number;
  /** A Whiteboard document, validated by the server on every write. */
  document: unknown[];
  lastEdit?: BoardEditSummary;
  createdAt: string;
}

// ── Owner answers ────────────────────────────────────────────────────────

/** A link as its owner sees it: never the token or its hash. */
export interface ArtifactLinkInfo {
  id: string;
  label?: string;
  createdAt: string;
  revokedAt?: string;
  /** When the respondent first opened the link. */
  openedAt?: string;
  /** When the respondent said they were done. */
  submittedAt?: string;
  /** Questions with a saved answer. */
  answered: number;
}

/** An artifact as listed. */
export interface ArtifactInfo {
  id: string;
  type: ArtifactType;
  title: string;
  projectId?: string;
  /** The thread whose agent made it, when one did. */
  threadId?: string;
  createdAt: string;
  /** Questions of a form; 0 for a board. */
  questionCount: number;
  /** A board's current version; absent for a form. */
  version?: number;
  links: ArtifactLinkInfo[];
}

/** One respondent's answers, by question id. */
export interface ArtifactLinkAnswers {
  linkId: string;
  answers: Record<string, string>;
}

export interface ArtifactDetail extends ArtifactInfo {
  content: FormContent;
  responses: ArtifactLinkAnswers[];
}

/** A new link. `path` holds the token and is answered once. */
export interface CreatedArtifactLink {
  link: ArtifactLinkInfo;
  /** The path to send, relative to the server's origin: `/f/<token>`. */
  path: string;
}

export interface CreatedArtifact {
  artifact: ArtifactInfo;
  link: CreatedArtifactLink;
}

/** The answers of one link as the questionnaire's Markdown, stubs filled in. */
export interface ArtifactAnswersMarkdown {
  markdown: string;
}

// ── Public form (no session; the link's token is the credential) ─────────

/** The path prefix of a form link in the web client. */
export const PUBLIC_FORM_PATH_PREFIX = '/f/';

/** A link token: 32 random bytes, base64url. */
export const artifactLinkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const saveFormAnswerBody = z
  .object({
    questionId: z.string().regex(/^q\d{1,4}$/),
    /** An empty answer removes the saved one. */
    answer: z.string().max(FORM_MAX_ANSWER_LENGTH),
  })
  .strict();
export type SaveFormAnswerBody = z.input<typeof saveFormAnswerBody>;

// Control characters except tab and line feed, the bidirectional overrides and
// isolates, and the invisible format characters. The zero-width joiner and
// non-joiner stay: emoji and several scripts are written with them.
const UNSAFE_ANSWER_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}]/gu;

/**
 * A respondent's answer as it is stored: line endings as line feeds, and
 * without the characters a reader cannot see. Those hide text from the member
 * who reads the answer while an agent or a terminal still acts on it (terminal
 * escape sequences, right-to-left overrides, zero-width and tag characters).
 * The words themselves are kept as written: they are shown as text, quoted in
 * the Markdown export, and never run.
 */
export function sanitizeFormAnswer(answer: string): string {
  return answer.replace(/\r\n?/g, '\n').replace(UNSAFE_ANSWER_CHARACTERS, '');
}

/** What a respondent's browser gets for a link. */
export interface PublicForm {
  content: FormContent;
  answers: Record<string, string>;
  submittedAt?: string;
}

export interface PublicFormSaved {
  ok: true;
  answered: number;
}

/** What a public form route answers when it refuses a request. */
export const publicFormRefusal = z.object({ error: z.string() });
