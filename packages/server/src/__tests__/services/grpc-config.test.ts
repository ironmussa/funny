// Regression: with 4 requests to a runner in flight at once, a page load that
// asks it some thirty things (git status per project, files, skills, models)
// spent seconds waiting in line: the runner answered each in milliseconds.
import { describe, expect, test } from 'bun:test';

import { resolveRunnerGrpcConfig } from '../../services/grpc/config.js';

describe('runner gRPC limits', () => {
  test('a page load does not wait in line behind four requests', () => {
    expect(resolveRunnerGrpcConfig({}).maxActiveTunnels).toBeGreaterThanOrEqual(16);
  });

  test('a deployment can still set its own ceiling', () => {
    expect(resolveRunnerGrpcConfig({ RUNNER_GRPC_MAX_ACTIVE_TUNNELS: '4' }).maxActiveTunnels).toBe(
      4,
    );
  });
});
