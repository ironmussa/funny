/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: contract
 * @domain layer: shared
 *
 * Declared human gates (`approval` steps) in a factory flow (openspec
 * factory-definition-and-measurement, D4): state machine (`open -> approved |
 * rejected | timed_out`), stored answers, and member answering input.
 */

import { z } from 'zod';

export const FACTORY_GATE_STATES = ['open', 'approved', 'rejected', 'timed_out'] as const;

export type FactoryGateState = (typeof FACTORY_GATE_STATES)[number];

export const FACTORY_GATE_DECISIONS = ['approved', 'rejected'] as const;

export type FactoryGateDecision = (typeof FACTORY_GATE_DECISIONS)[number];

export interface FactoryGateAnswer {
  id: string;
  runId: string;
  stepId: string;
  visit: string;
  message: string;
  state: FactoryGateState;
  /** The PR head commit when the gate opened, or null when the run has no PR yet. */
  headSha: string | null;
  /** Member who answered the gate, or null while open / timed out. */
  answeredBy: string | null;
  /** Optional comment supplied by the member (required or recommended on reject). */
  comment: string | null;
  openedAt: string;
  /** ISO timestamp when an unanswered gate expires, or null when no timeout was declared. */
  expiresAt: string | null;
  answeredAt: string | null;
}

export const answerFactoryGateInput = z
  .object({
    projectId: z.string().min(1),
    runId: z.string().min(1),
    gateId: z.string().min(1),
    decision: z.enum(FACTORY_GATE_DECISIONS),
    comment: z.string().trim().max(2000).optional(),
    /** Required when the gate was opened against a pull request head commit. */
    expectedSha: z.string().min(1).nullable().optional(),
  })
  .strict();

export type AnswerFactoryGateInput = z.infer<typeof answerFactoryGateInput>;
