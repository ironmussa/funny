/**
 * The steps of a public form (openspec form-artifacts): an introduction, one
 * screen per question, and a closing screen. Pure, so the page only renders.
 */

import type { FormContent, FormQuestion } from '@funny/shared/contracts/artifacts';

/** `intro`, a question's index, or `done`. */
export type FormStep = 'intro' | 'done' | number;

/** The index of the question a step shows, or null on the introduction and the closing screen. */
export function questionIndex(step: FormStep): number | null {
  return step === 'intro' || step === 'done' ? null : step;
}

/** A question with what its screen shows around it. */
export interface FormQuestionStep {
  question: FormQuestion;
  /** The theme it is asked under. */
  section: string;
  /** Its position among all questions, from 1. */
  position: number;
}

export function questionSteps(content: FormContent): FormQuestionStep[] {
  const steps: FormQuestionStep[] = [];
  for (const section of content.sections) {
    for (const question of section.questions) {
      steps.push({ question, section: section.title, position: steps.length + 1 });
    }
  }
  return steps;
}

const isAnswered = (answers: Readonly<Record<string, string>>, id: string) =>
  (answers[id] ?? '').trim() !== '';

/** The index of the first question with no answer, or -1 when every one has. */
export function firstUnanswered(
  steps: readonly FormQuestionStep[],
  answers: Readonly<Record<string, string>>,
): number {
  return steps.findIndex((step) => !isAnswered(answers, step.question.id));
}

export function answeredCount(
  steps: readonly FormQuestionStep[],
  answers: Readonly<Record<string, string>>,
): number {
  return steps.filter((step) => isAnswered(answers, step.question.id)).length;
}

/**
 * Where a respondent lands when they open the link: the introduction the first
 * time, the first unanswered question when they come back, and the closing
 * screen when nothing is left or they already said they were done.
 */
export function initialStep(
  steps: readonly FormQuestionStep[],
  answers: Readonly<Record<string, string>>,
  submitted: boolean,
): FormStep {
  if (submitted) return 'done';
  if (answeredCount(steps, answers) === 0) return 'intro';
  const next = firstUnanswered(steps, answers);
  return next === -1 ? 'done' : next;
}

export function nextStep(step: FormStep, total: number): FormStep {
  if (step === 'done') return 'done';
  const next = step === 'intro' ? 0 : step + 1;
  return next >= total ? 'done' : next;
}

export function previousStep(step: FormStep, total: number): FormStep {
  if (step === 'intro' || step === 0) return 'intro';
  if (step === 'done') return total > 0 ? total - 1 : 'intro';
  return step - 1;
}

/** How far along a step is, from 0 to 100. */
export function stepProgress(step: FormStep, total: number): number {
  if (step === 'intro' || total === 0) return 0;
  if (step === 'done') return 100;
  return Math.round((step / total) * 100);
}
