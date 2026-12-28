import { describe, expect, test } from 'bun:test';

import {
  WORKFLOW_APPROVAL_WRITTEN_FROM,
  WORKFLOW_RUN_WRITTEN_FROM,
} from '../workflow-run-machine.js';

describe('workflow run machine', () => {
  test('a run ends once, and only a failed one works again', () => {
    expect(WORKFLOW_RUN_WRITTEN_FROM).toEqual({
      running: ['failed'],
      completed: ['running'],
      failed: ['running'],
      cancelled: ['running'],
    });
  });

  test('an approval leaves open once', () => {
    expect(WORKFLOW_APPROVAL_WRITTEN_FROM).toEqual({
      open: [],
      approved: ['open'],
      rejected: ['open'],
      expired: ['open'],
      closed: ['open'],
    });
  });
});
