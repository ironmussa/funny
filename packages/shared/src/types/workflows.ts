import type { JsonObject } from '../json.js';

export type WorkflowSource = 'built-in' | 'user';

export type WorkflowNodeRunStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'failed'
  /** Stopped with its run, or because another branch failed. */
  | 'cancelled'
  | 'waiting_approval'
  /** Waiting for a slot of its concurrency group (another run holds it). */
  | 'waiting_slot';

export interface WorkflowDiagnostic {
  path: string;
  message: string;
  /**
   * An `error` makes the workflow invalid (it cannot be saved or run); a
   * `warning` is shown but blocks nothing. Missing means `error`.
   */
  severity?: 'error' | 'warning';
}

/** Whether a diagnostic makes the workflow invalid (missing severity is an error). */
export function isErrorDiagnostic(diagnostic: WorkflowDiagnostic): boolean {
  return diagnostic.severity !== 'warning';
}

export interface WorkflowSummary {
  name: string;
  description?: string;
  source: WorkflowSource;
  filePath?: string;
  hasOverride: boolean;
  /** Identifies the definition, with the workflows it calls: what a run says it was shown. */
  digest?: string;
}

export interface WorkflowGraphDto {
  nodes: unknown[];
  edges: unknown[];
}

export interface WorkflowDefinitionResponse {
  summary: WorkflowSummary;
  yaml: string;
  parsed: unknown;
  graph: WorkflowGraphDto;
  diagnostics: WorkflowDiagnostic[];
}

export interface WorkflowListResponse {
  workflows: WorkflowSummary[];
  warnings: string[];
}

export interface WorkflowValidateRequest {
  yaml: string;
}

export interface WorkflowValidateResponse {
  ok: boolean;
  parsed?: unknown;
  graph?: WorkflowGraphDto;
  diagnostics: WorkflowDiagnostic[];
}

export interface WorkflowSaveRequest {
  projectId: string;
  yaml: string;
}

export interface WorkflowSaveResponse {
  ok: true;
  workflow: WorkflowDefinitionResponse;
}

export interface WorkflowRunRequest {
  threadId: string;
  workflowName?: string;
  prompt?: string;
  inputs?: JsonObject;
  /** The definition the member was shown; the project's own when absent. */
  digest?: string;
}

/** The `code` of a run refused because the thread's checkout has another definition. */
export const WORKFLOW_DIFFERS = 'workflow-differs';

export interface WorkflowRunResponse {
  runId: string;
  pipelineRunId: string;
}

export interface WorkflowCancelResponse {
  ok: true;
  found: boolean;
}

export interface WorkflowNodeRunState {
  runId: string;
  workflowName: string;
  nodeId: string;
  status: WorkflowNodeRunStatus;
  message?: string;
  metadata?: JsonObject;
}

/** A run started, ended, was resumed, or waits for something else than before. */
export interface WorkflowRunChanged {
  runId: string;
  projectId: string;
}
