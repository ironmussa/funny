/**
 * Pipeline handler wiring tests.
 *
 * Tests that pipeline handlers are correctly registered in the
 * handler-registry and respond to the expected events.
 */
import { beforeEach, describe, test, expect, vi, mock } from 'bun:test';

import { mocked } from '@funny/test-kit';

// ── Mocks ────────────────────────────────────────────────────

mock.module('bun:sqlite', () => ({ Database: vi.fn() }));
mock.module('../../db/index.js', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          all: vi.fn(() => []),
          get: vi.fn(),
        })),
      })),
    })),
    insert: vi.fn(() => ({ values: vi.fn(() => ({ run: vi.fn() })) })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(() => ({ run: vi.fn() })) })),
    })),
    delete: vi.fn(() => ({ where: vi.fn(() => ({ run: vi.fn() })) })),
  },
}));
mock.module('../../services/agent-runner-control.js', () => ({
  startAgent: vi.fn(),
  isAgentRunning: vi.fn(() => false),
  isAgentStarting: () => false,
}));
mock.module('../../services/thread-service/create.js', () => ({
  createAndStartThread: vi.fn(),
}));
mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emitToUser: vi.fn(), broadcast: vi.fn() },
}));
mock.module('../../services/thread-manager.js', () => ({
  getThread: vi.fn(),
  getThreadWithMessages: vi.fn(),
  updateThread: vi.fn(),
}));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/thread-event-bus.js', () => ({
  threadEventBus: {
    on: vi.fn(),
    removeListener: vi.fn(),
  },
}));
mock.module('../../services/pipeline-manager.js', () => ({
  getPipelineForProject: vi.fn(() => Promise.resolve(null)),
  startPipelineRun: vi.fn(),
}));
mock.module('../../services/git-workflow-service.js', () => ({
  isWorkflowActive: vi.fn(() => false),
}));

import { isWorkflowActive } from '../../services/git-workflow-service.js';
import { pipelineTriggerHandler } from '../../services/handlers/pipeline-trigger-handler.js';
import {
  getPipelineForProject,
  startPipelineRun,
  type PipelineConfig,
} from '../../services/pipeline-manager.js';
import { createHandlerContext } from '../helpers/builders-handlers.js';

function buildPipelineConfig(overrides: Partial<PipelineConfig> = {}): PipelineConfig {
  return {
    id: 'pipe-1',
    projectId: 'proj-1',
    userId: 'u-1',
    name: 'Review',
    enabled: true,
    reviewModel: 'sonnet',
    fixModel: 'sonnet',
    maxIterations: 3,
    precommitFixEnabled: false,
    precommitFixModel: 'sonnet',
    precommitFixMaxIterations: 3,
    testEnabled: false,
    testFixEnabled: false,
    testFixModel: 'sonnet',
    testFixMaxIterations: 3,
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────

describe('pipelineTriggerHandler', () => {
  test('has correct metadata', () => {
    expect(pipelineTriggerHandler.name).toBe('pipeline:trigger-on-commit');
    expect(pipelineTriggerHandler.event).toBe('git:committed');
  });

  test('action function is defined', () => {
    expect(typeof pipelineTriggerHandler.action).toBe('function');
  });

  test('returns silently for events without pipeline', async () => {
    await expect(
      pipelineTriggerHandler.action(
        {
          threadId: 't-1',
          userId: 'u-1',
          projectId: 'proj-1',
          message: 'test',
          cwd: '/tmp',
        },
        createHandlerContext(),
      ),
    ).resolves.toBeUndefined();
  });
});

// A commit made inside a commit workflow (commit node, review-fix commit-fix,
// test-fixer) is not marked on the event: the handler relies on
// isWorkflowActive alone to avoid a second review beside the embedded one.
describe('pipelineTriggerHandler workflow guard', () => {
  const event = {
    threadId: 't-1',
    userId: 'u-1',
    projectId: 'proj-1',
    message: 'feat: x',
    cwd: '/tmp',
    commitSha: 'abc123',
  };

  beforeEach(() => {
    mocked(startPipelineRun).mockClear();
    mocked(getPipelineForProject).mockResolvedValue(buildPipelineConfig({ id: 'pipe-1' }));
    mocked(isWorkflowActive).mockReturnValue(false);
  });

  test('starts a pipeline run when no workflow is active', async () => {
    await pipelineTriggerHandler.action(event, createHandlerContext());
    expect(startPipelineRun).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't-1', projectId: 'proj-1', commitSha: 'abc123' }),
    );
  });

  test('skips when a workflow is active for the thread', async () => {
    mocked(isWorkflowActive).mockImplementation((id) => id === 't-1');
    await pipelineTriggerHandler.action(event, createHandlerContext());
    expect(startPipelineRun).not.toHaveBeenCalled();
  });

  test('skips when a workflow is active for the project', async () => {
    mocked(isWorkflowActive).mockImplementation((id) => id === 'proj-1');
    await pipelineTriggerHandler.action(event, createHandlerContext());
    expect(startPipelineRun).not.toHaveBeenCalled();
  });
});
