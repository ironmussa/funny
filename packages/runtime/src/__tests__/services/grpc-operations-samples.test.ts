import { describe, expect, test } from 'bun:test';

import { DATA_OPERATIONS } from '@funny/shared/runner-data-operations';
import { DATA_OPERATION_SAMPLES } from '@funny/shared/runner-data-operations/samples';

import {
  mapRunnerOperation,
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
      DATA_OPERATIONS.map((operation): string => operation.name).sort(),
    );
    expect(Object.keys(DATA_OPERATION_SAMPLES)).toHaveLength(103);
  });

  for (const [name, samples] of Object.entries(DATA_OPERATION_SAMPLES)) {
    test(`${name} maps each sample body to its protobuf field and value`, () => {
      for (const sample of samples.cases) {
        // SAFETY: the test above checks the sample names are exactly the operation names.
        expect(mapRunnerOperation(name as RunnerOperationEventType, sample.body)).toEqual({
          kind: samples.kind,
          value: sample.value,
        });
      }
    });
  }
});
