import { describe, expect, test } from 'bun:test';

import { laneDeliveryStage, type FactoryLaneDeliveryInput } from '../contracts/factory-lanes.js';

const lane = (over: Partial<FactoryLaneDeliveryInput> = {}): FactoryLaneDeliveryInput => ({
  state: 'active',
  finishPrNumber: null,
  finishState: 'idle',
  finishReview: null,
  mergedRunCount: 0,
  ...over,
});

describe('laneDeliveryStage (openspec factory-delivery, D2)', () => {
  test('an active lane with nothing merged and no finish pull request delivers nothing', () => {
    expect(laneDeliveryStage(lane())).toBeNull();
  });

  test('merged runs without a finish pull request are collecting', () => {
    expect(laneDeliveryStage(lane({ mergedRunCount: 3 }))).toBe('collecting');
  });

  test('an agent settling picks is building', () => {
    expect(laneDeliveryStage(lane({ mergedRunCount: 3, finishState: 'resolving' }))).toBe(
      'building',
    );
  });

  test('a finish that failed needs a person', () => {
    expect(
      laneDeliveryStage(lane({ mergedRunCount: 3, finishState: 'needs_human', finishPrNumber: 9 })),
    ).toBe('needs_person');
  });

  test('an open finish pull request is open, until a review asks for changes', () => {
    expect(laneDeliveryStage(lane({ mergedRunCount: 11, finishPrNumber: 2183 }))).toBe('open');
    expect(
      laneDeliveryStage(
        lane({ mergedRunCount: 11, finishPrNumber: 2183, finishReview: 'approved' }),
      ),
    ).toBe('open');
    expect(
      laneDeliveryStage(
        lane({ mergedRunCount: 11, finishPrNumber: 2183, finishReview: 'changes_requested' }),
      ),
    ).toBe('changes_requested');
  });

  test('a finished lane delivered its runs', () => {
    expect(
      laneDeliveryStage(lane({ state: 'finished', mergedRunCount: 11, finishPrNumber: 2183 })),
    ).toBeNull();
  });
});
