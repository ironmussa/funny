import { describe, expect, test } from 'bun:test';

import type { FormContent } from '@funny/shared/contracts/artifacts';

import {
  answeredCount,
  firstUnanswered,
  initialStep,
  nextStep,
  previousStep,
  questionSteps,
  stepProgress,
} from '@/lib/public-form/steps';

const content: FormContent = {
  title: 'T',
  sections: [
    {
      title: 'A',
      questions: [
        { id: 'q1', text: 'One?' },
        { id: 'q2', text: 'Two?' },
      ],
    },
    { title: 'B', questions: [{ id: 'q3', text: 'Three?' }] },
  ],
};
const steps = questionSteps(content);

describe('public form steps', () => {
  test('questions carry their theme and position', () => {
    expect(steps.map((s) => [s.question.id, s.section, s.position])).toEqual([
      ['q1', 'A', 1],
      ['q2', 'A', 2],
      ['q3', 'B', 3],
    ]);
  });

  test('a first visit opens on the introduction', () => {
    expect(initialStep(steps, {}, false)).toBe('intro');
  });

  test('a return visit opens on the first unanswered question', () => {
    expect(initialStep(steps, { q1: 'a', q3: 'c' }, false)).toBe(1);
    // A blank answer is no answer.
    expect(initialStep(steps, { q1: 'a', q2: '  ' }, false)).toBe(1);
  });

  test('nothing left, or already done, opens on the closing screen', () => {
    expect(initialStep(steps, { q1: 'a', q2: 'b', q3: 'c' }, false)).toBe('done');
    expect(initialStep(steps, { q1: 'a' }, true)).toBe('done');
  });

  test('next and back walk intro → questions → done and back', () => {
    expect(nextStep('intro', 3)).toBe(0);
    expect(nextStep(1, 3)).toBe(2);
    expect(nextStep(2, 3)).toBe('done');
    expect(nextStep('done', 3)).toBe('done');
    expect(previousStep('done', 3)).toBe(2);
    expect(previousStep(1, 3)).toBe(0);
    expect(previousStep(0, 3)).toBe('intro');
    expect(previousStep('intro', 3)).toBe('intro');
  });

  test('counts and progress', () => {
    expect(answeredCount(steps, { q1: 'a', q2: ' ' })).toBe(1);
    expect(firstUnanswered(steps, { q1: 'a', q2: 'b', q3: 'c' })).toBe(-1);
    expect(stepProgress('intro', 3)).toBe(0);
    expect(stepProgress(1, 3)).toBe(33);
    expect(stepProgress('done', 3)).toBe(100);
  });
});
