/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 *
 * The journal of one run and of the workflows it calls (openspec
 * durable-workflow-runs, D9). The engine names a called workflow
 * `<run>/<node>/<visit>`; its executions are stored under the run itself, with
 * the rest of that name before their node id. A server that lost the run
 * cannot write, so a step that must record itself first does not start.
 */
import type { Journal, JournalEntry } from '@funny/pipelines';
import type { JsonObject } from '@funny/shared/json';
import type { NodeOutput, YamlPipelineContext } from '@funny/workflows/compiler';
import { z } from 'zod';

import { workflowRunExecutions } from '../../db/schema.js';
import {
  createWorkflowJournalRepository,
  databaseJournal,
  type JournalCodec,
} from '../workflow-engine/journal-repository.js';

const storedContext = z.object({
  inputs: z.record(z.string(), z.json()),
  outputs: z.record(
    z.string(),
    z.object({
      output: z.json().optional(),
      json: z.record(z.string(), z.json()).optional(),
      error: z.string().optional(),
    }),
  ),
});

type StoredContext = { inputs: JsonObject; outputs: Record<string, NodeOutput> };

export const executionRepository = createWorkflowJournalRepository(workflowRunExecutions);

/** The engine's run id of an execution as the prefix its node id is stored with. */
function prefixOf(rootId: string, engineRunId: string): string {
  return engineRunId === rootId ? '' : `${engineRunId.slice(rootId.length + 1)}/`;
}

/** An execution's node id as it is stored under the run. */
export const storedNodeId = (rootId: string, engineRunId: string, nodeId: string) =>
  `${prefixOf(rootId, engineRunId)}${nodeId}`;

/** A stored node id below `prefix`, or undefined for one of another level. */
function nodeBelow(prefix: string, stored: string): string | undefined {
  if (!stored.startsWith(prefix)) return undefined;
  const id = stored.slice(prefix.length);
  return id.includes('/') ? undefined : id;
}

export interface RunJournalHost {
  runId: string;
  /** The context of the run's start: its provider, reporter and folder are not stored. */
  live: () => YamlPipelineContext;
  /** Whether this server still drives the run. */
  held(): Promise<boolean>;
  /** An execution was stored, under its stored node id. */
  recorded(entry: RecordedStep): Promise<void>;
}

/** What was just stored of a step's execution. */
export type RecordedStep = Pick<
  JournalEntry<unknown>,
  'nodeId' | 'visit' | 'attempt' | 'status' | 'error'
>;

/** Where an execution stored as `nodeId` ran, as the engine names it. */
export function engineExecutionOf(rootId: string, nodeId: string) {
  const at = nodeId.lastIndexOf('/');
  return at === -1
    ? { runId: rootId, nodeId }
    : { runId: `${rootId}/${nodeId.slice(0, at)}`, nodeId: nodeId.slice(at + 1) };
}

export function createRunJournal(host: RunJournalHost): Journal<YamlPipelineContext> {
  const codec: JournalCodec<YamlPipelineContext, StoredContext> = {
    encode: ({ inputs, outputs }) => ({ inputs, outputs }),
    decode: (stored) => ({ ...host.live(), ...storedContext.parse(stored) }),
  };
  const stored = databaseJournal(executionRepository, codec);
  return {
    async load(engineRunId) {
      const prefix = prefixOf(host.runId, engineRunId);
      const entries = await stored.load(host.runId);
      return entries.flatMap((entry) => {
        const nodeId = nodeBelow(prefix, entry.nodeId);
        return nodeId === undefined ? [] : [{ ...entry, runId: engineRunId, nodeId }];
      });
    },
    async record(entry) {
      if (!(await host.held())) throw new Error('This server no longer drives the run');
      const nodeId = storedNodeId(host.runId, entry.runId, entry.nodeId);
      await stored.record({ ...entry, runId: host.runId, nodeId });
      const { visit, attempt, status, error } = entry;
      await host.recorded({ nodeId, visit, attempt, status, error });
    },
  };
}
