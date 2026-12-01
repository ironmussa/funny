import { describe, expect, test } from 'bun:test';

import { DATA_OPERATION_SAMPLES } from '@funny/shared/runner-data-operations/samples';

import {
  RUNNER_OPERATION_EVENT_TYPES,
  mapRunnerOperation,
  normalizeRunnerOperationValue,
  type RunnerOperationEventType,
} from '../../services/grpc-operations-adapter.js';

/**
 * The runner's half of the data operation samples: what a caller's body
 * becomes on the wire. The samples were written before the operations were
 * declared in one catalog, so this pins the mapping across that move.
 */
describe('runner data operation samples', () => {
  test('every operation has a sample', () => {
    expect(Object.keys(DATA_OPERATION_SAMPLES).sort()).toEqual(
      [...RUNNER_OPERATION_EVENT_TYPES].sort(),
    );
    expect(Object.keys(DATA_OPERATION_SAMPLES)).toHaveLength(76);
  });

  for (const [name, samples] of Object.entries(DATA_OPERATION_SAMPLES)) {
    test(`${name} maps each sample body to its protobuf field and value`, () => {
      for (const sample of samples.cases) {
        // SAFETY: the test above checks the sample names are exactly the operation names.
        const mapped = mapRunnerOperation(name as RunnerOperationEventType, sample.body);
        expect({
          kind: mapped.kind,
          value: normalizeRunnerOperationValue(mapped.kind, mapped.value),
        }).toEqual({ kind: samples.kind, value: sample.value });
      }
    });
  }
});
