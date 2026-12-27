/**
 * What the issue factory's smaller read-only roles end their last message
 * with, as one fenced json block: the comment triage, a lane's finish
 * analysis and a scorer. The server validates the answer with these schemas
 * and the conversation shows it as a card. The larger roles' answers (triage,
 * spec, review, sentinel) are in `factory.ts` and `factory-spec.ts`.
 */
import { z } from 'zod';

/** At most this many comments go into one triage. */
export const MAX_TRIAGE_BATCH = 30;

const PR_COMMENT_DECISIONS = ['change', 'answer', 'decline', 'clarify', 'no_action'] as const;

/** The comment triage's result: one item per comment, by its label (`c1`, `c2`, …). */
export const prCommentTriageResultSchema = z.object({
  comments: z
    .array(
      z
        .object({
          id: z.string().min(1).max(10),
          decision: z.enum(PR_COMMENT_DECISIONS),
          reply: z.string().max(4000).optional(),
          change: z.string().max(4000).optional(),
          /**
           * On a lane's finish pull request: the issue of the run the change
           * comes from, when the comment names one (openspec factory-delivery).
           */
          issue: z.number().int().positive().optional(),
          /** On a lane's finish pull request: a short title for the follow-up issue. */
          title: z.string().max(200).optional(),
          /**
           * On a lane's finish pull request: the independent fixes one comment
           * asks for, each its own follow-up issue (instead of `change`).
           */
          parts: z
            .array(
              z.object({
                title: z.string().max(200).optional(),
                change: z.string().min(1).max(4000),
                issue: z.number().int().positive().optional(),
              }),
            )
            .max(10)
            .optional(),
        })
        .refine((item) => item.decision === 'no_action' || !!item.reply?.trim(), {
          message: 'every decision but no_action needs a reply',
        })
        .refine(
          (item) =>
            item.decision !== 'change' || !!item.change?.trim() || (item.parts?.length ?? 0) > 0,
          {
            message: 'a change decision needs the change',
          },
        ),
    )
    .max(MAX_TRIAGE_BATCH),
});

export type PrCommentTriageResult = z.output<typeof prCommentTriageResultSchema>;

/** What the analysis agent answers, as one fenced json block. */
export const laneFinishAnalysisSchema = z
  .object({
    summary: z.string().min(1).max(8000),
    door: z.enum(['one-way', 'two-way']),
    doorReason: z.string().min(1).max(1000),
    blastRadius: z.enum(['narrow', 'moderate', 'wide']),
    risks: z
      .array(z.object({ area: z.string().min(1).max(200), risk: z.string().min(1).max(1000) }))
      .max(20),
    /** The review of the lane as a whole, on the two axes of the `code-review` skill. */
    findings: z
      .array(
        z.object({
          axis: z.enum(['spec', 'standards']),
          severity: z.enum(['critical', 'high', 'medium', 'low']),
          title: z.string().min(1).max(300),
          detail: z.string().max(2000).optional(),
          path: z.string().max(500).optional(),
          /** Standards only: the written rule it breaks. Absent: a code smell. */
          rule: z.string().max(500).optional(),
        }),
      )
      .max(40)
      .default([]),
  })
  .strict();
export type LaneFinishAnalysis = z.infer<typeof laneFinishAnalysisSchema>;

/** What a scorer answers: one of its declared labels, and why. */
export const scorerOutputSchema = z.object({
  label: z.string().trim().min(1),
  rationale: z.string().trim().min(1).max(4_000),
});
export type ScorerOutput = z.output<typeof scorerOutputSchema>;
