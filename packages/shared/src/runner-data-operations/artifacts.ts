/**
 * Artifacts (openspec form-artifacts): a thread's agent makes a form from a
 * questionnaire's Markdown and reads the answers back, through the runner's
 * `funny-artifact` command. The server acts as the thread's owner. A sandbox
 * runner sends neither: a sandbox agent must not publish a page in the
 * owner's name.
 */

import { z } from 'zod';

import type { BoardArtifact } from '../contracts/artifacts.js';
import { defineDataOperation, returns, type AgentToolAnswer } from './define.js';
import { id, optionalText, text } from './fields.js';
import type { FromWire, ToWire } from './wire.js';

/** A board write as its agent reads it: the board, and the ids the edit wrote. */
export interface BoardWriteValue {
  board: BoardArtifact;
  /** The element the edit landed on, for the agent's next edit. */
  targetId?: string;
  /** Ids of the units the edit wrote with it (a diagram's nodes, a node's edge). */
  childIds?: string[];
}

/** One link's answers, as the questionnaire's Markdown with the answers quoted. */
export interface ArtifactLinkAnswersValue {
  linkId: string;
  label: string | null;
  answered: number;
  submitted: boolean;
  revoked: boolean;
  markdown: string;
}

const sendArtifactId: ToWire = (input) => ({
  threadId: input.threadId,
  artifactId: input.artifactId,
});
const readArtifactId: FromWire = (value) => ({
  threadId: value.threadId,
  artifactId: value.artifactId,
});

/** An operation about one artifact of the agent's thread: never from a sandbox. */
const ARTIFACT_OF_THREAD = {
  scope: 'refs',
  sandbox: 'never',
  persistent: false,
  input: z.object({ threadId: id, artifactId: id }),
  toWire: sendArtifactId,
  fromWire: readArtifactId,
} as const;

export const ARTIFACT_OPERATIONS = [
  // The service refuses Markdown that is not a questionnaire with an answer the
  // command prints. `path` is the link (`/f/<token>`), answered this once; `origin` is the
  // server's public address when it knows one.
  defineDataOperation({
    name: 'data:create_form_artifact',
    kind: 'createFormArtifact',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, markdown: text, linkLabel: optionalText }),
    output:
      returns<
        AgentToolAnswer<
          'data:create_form_artifact_response',
          { id: string; title: string; questionCount: number; path: string; origin?: string }
        >
      >(),
    toWire: (input) => ({
      threadId: input.threadId,
      markdown: input.markdown,
      linkLabel: input.linkLabel,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      markdown: value.markdown,
      linkLabel: value.linkLabel,
    }),
  }),
  defineDataOperation({
    name: 'data:get_artifact_answers',
    kind: 'getArtifactAnswers',
    ...ARTIFACT_OF_THREAD,
    output:
      returns<
        AgentToolAnswer<
          'data:get_artifact_answers_response',
          { title: string; questionCount: number; links: ArtifactLinkAnswersValue[] }
        >
      >(),
  }),
  // Boards (openspec board-artifacts): the agent draws a board in its own
  // thread, as the thread's owner. Documents and edits travel as JSON text in
  // Whiteboard's format; the server parses and validates them, with an answer
  // the command prints.
  defineDataOperation({
    name: 'data:create_board_artifact',
    kind: 'createBoardArtifact',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, title: text, documentJson: optionalText }),
    output: returns<AgentToolAnswer<'data:create_board_artifact_response', BoardWriteValue>>(),
    toWire: (input) => ({
      threadId: input.threadId,
      title: input.title,
      ...(input.documentJson !== undefined && { documentJson: input.documentJson }),
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      title: value.title,
      ...(value.documentJson !== undefined && { documentJson: value.documentJson }),
    }),
  }),
  defineDataOperation({
    name: 'data:edit_board_artifact',
    kind: 'editBoardArtifact',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, artifactId: id, editJson: text }),
    output: returns<AgentToolAnswer<'data:edit_board_artifact_response', BoardWriteValue>>(),
    toWire: (input) => ({
      threadId: input.threadId,
      artifactId: input.artifactId,
      editJson: input.editJson,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      artifactId: value.artifactId,
      editJson: value.editJson,
    }),
  }),
  defineDataOperation({
    name: 'data:get_board_artifact',
    kind: 'getBoardArtifact',
    ...ARTIFACT_OF_THREAD,
    output:
      returns<AgentToolAnswer<'data:get_board_artifact_response', { board: BoardArtifact }>>(),
  }),
] as const;
