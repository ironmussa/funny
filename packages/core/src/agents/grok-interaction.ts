/**
 * The two requests Grok sends to its client outside ACP's own methods: a
 * question to the user (`_x.ai/ask_user_question`) and a plan to approve
 * (`_x.ai/exit_plan_mode`). Pure translation between Grok's payloads and the
 * question and plan cards funny shows; `grok-acp.ts` does the waiting.
 */

import type { JsonObject } from '@funny/shared/json';
import { PLAN_ACCEPTED_RESPONSE } from '@funny/shared/models';
import { z } from 'zod';

import { answersFromText } from './codex-items.js';

export const GROK_ASK_USER_METHOD = '_x.ai/ask_user_question';
export const GROK_EXIT_PLAN_METHOD = '_x.ai/exit_plan_mode';

export const grokAskUserSchema = z.object({
  toolCallId: z.string(),
  questions: z
    .array(
      z.object({
        question: z.string(),
        options: z
          .array(z.object({ label: z.string(), description: z.string().nullish() }))
          .nullish(),
        multiSelect: z.boolean().nullish(),
      }),
    )
    .min(1),
});

export const grokExitPlanSchema = z.object({
  toolCallId: z.string(),
  planContent: z.string().nullish(),
});

type GrokAskUser = z.infer<typeof grokAskUserSchema>;

/** `Accepted` answers each question's text with labels; free text goes in its notes. */
export type GrokAskUserResponse =
  | { outcome: 'cancelled' }
  | {
      outcome: 'accepted';
      answers: Record<string, string[]>;
      annotations?: Record<string, { notes: string }>;
    };

export type GrokExitPlanResponse =
  | { outcome: 'approved' }
  | { outcome: 'cancelled'; feedback?: string };

/** The card names a question by its header, which Grok does not send. */
function questionHeader(index: number): string {
  return `Q${index + 1}`;
}

/** Grok's questions as an `AskUserQuestion` input, the card funny already shows. */
export function grokQuestionInput(request: GrokAskUser): JsonObject {
  return {
    questions: request.questions.map((q, i) => ({
      header: questionHeader(i),
      question: q.question,
      multiSelect: q.multiSelect ?? false,
      options: (q.options ?? []).map((o) => ({
        label: o.label,
        description: o.description ?? '',
      })),
    })),
  };
}

/** The user's reply to the question card; null when nobody answered it. */
export function grokAnswer(request: GrokAskUser, text: string | null): GrokAskUserResponse {
  if (text === null) return { outcome: 'cancelled' };
  const asked = request.questions.map((q, i) => ({
    id: q.question,
    header: questionHeader(i),
    options: q.options,
  }));
  const given = answersFromText({ questions: asked }, text);
  const answers: Record<string, string[]> = {};
  const annotations: Record<string, { notes: string }> = {};
  for (const { id, options } of asked) {
    const labels = new Set(options?.map((o) => o.label));
    const picked = given[id].answers.filter((answer) => labels.has(answer));
    const typed = given[id].answers.filter((answer) => !labels.has(answer));
    answers[id] = picked.length > 0 ? picked : ['Other'];
    if (typed.length > 0) annotations[id] = { notes: typed.join('\n') };
  }
  if (Object.keys(annotations).length === 0) return { outcome: 'accepted', answers };
  return { outcome: 'accepted', answers, annotations };
}

/** The user's reply to the plan card: anything but an acceptance asks for changes. */
export function grokPlanDecision(text: string | null): GrokExitPlanResponse {
  if (text === null) return { outcome: 'cancelled' };
  if (text.trim() === PLAN_ACCEPTED_RESPONSE) return { outcome: 'approved' };
  return { outcome: 'cancelled', feedback: text };
}
