import { describe, expect, test } from 'bun:test';

import { reviewStateOf, type ReviewOfState } from '../../../services/factory/github/index.js';

const review = (author: string, reviewState: string, minute: number): ReviewOfState => ({
  author,
  reviewState,
  createdAt: `2026-12-01T10:${String(minute).padStart(2, '0')}:00Z`,
});
const writers = (author: string) => author !== 'outsider' && author !== 'funny-factory[bot]';

describe('reviewStateOf (openspec factory-delivery, D4)', () => {
  test('no review: none', () => {
    expect(reviewStateOf([], writers)).toBe('none');
  });

  test("each reviewer's latest decision wins", () => {
    expect(
      reviewStateOf([review('ana', 'CHANGES_REQUESTED', 1), review('ana', 'APPROVED', 2)], writers),
    ).toBe('approved');
    expect(
      reviewStateOf([review('ana', 'APPROVED', 1), review('ana', 'CHANGES_REQUESTED', 2)], writers),
    ).toBe('changes_requested');
  });

  test('a later comment review keeps the earlier decision', () => {
    expect(
      reviewStateOf(
        [review('ana', 'CHANGES_REQUESTED', 1), review('ana', 'COMMENTED', 2)],
        writers,
      ),
    ).toBe('changes_requested');
  });

  test('a dismissed review is dropped', () => {
    expect(
      reviewStateOf(
        [review('ana', 'CHANGES_REQUESTED', 1), review('ana', 'DISMISSED', 2)],
        writers,
      ),
    ).toBe('none');
  });

  test("a non-writer's and the factory's own reviews do not count", () => {
    expect(
      reviewStateOf(
        [review('outsider', 'CHANGES_REQUESTED', 1), review('funny-factory[bot]', 'APPROVED', 2)],
        writers,
      ),
    ).toBe('none');
  });

  test('one reviewer asking for changes outweighs another approving', () => {
    expect(
      reviewStateOf([review('ana', 'APPROVED', 1), review('bo', 'CHANGES_REQUESTED', 2)], writers),
    ).toBe('changes_requested');
  });

  test('the order GitHub lists them in does not matter', () => {
    expect(
      reviewStateOf([review('ana', 'APPROVED', 5), review('ana', 'CHANGES_REQUESTED', 1)], writers),
    ).toBe('approved');
  });
});
