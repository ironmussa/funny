import {
  definedJsonFields,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from '@funny/shared/json';

import type { FileRef, SymbolRef } from '@/lib/thread-payload';

export interface WorkflowInvocation {
  workflowName: string;
  prompt?: string;
  inputs?: JsonObject;
}

export type WorkflowInvocationParseResult =
  | { ok: true; invocation: WorkflowInvocation | null }
  | { ok: false; error: string };

const WORKFLOW_INVOCATION_RE = /^\s*>>\s*([a-z][a-z0-9-]*)(?:\s+([\s\S]*?))?\s*$/;

export function parseWorkflowInvocation(prompt: string): WorkflowInvocationParseResult {
  const match = WORKFLOW_INVOCATION_RE.exec(prompt);
  if (!match) return { ok: true, invocation: null };

  const workflowName = match[1];
  const tail = match[2]?.trim();
  if (!tail) return { ok: true, invocation: { workflowName } };

  if (tail.startsWith('{')) {
    try {
      const parsed: JsonValue = JSON.parse(tail);
      if (!isJsonObject(parsed)) {
        return { ok: false, error: 'Workflow inputs must be a JSON object.' };
      }
      return { ok: true, invocation: { workflowName, inputs: parsed } };
    } catch {
      return { ok: false, error: 'Workflow inputs must be valid JSON.' };
    }
  }

  return { ok: true, invocation: { workflowName, prompt: tail } };
}

/** The request body that runs a workflow. */
interface WorkflowRunBody {
  prompt?: string;
  inputs?: JsonObject;
}

export function buildWorkflowRunBody(
  invocation: WorkflowInvocation,
  refs: { fileReferences?: FileRef[]; symbolReferences?: SymbolRef[] } = {},
): WorkflowRunBody {
  const inputs: JsonObject = { ...invocation.inputs };
  if (refs.fileReferences?.length)
    inputs.fileReferences = refs.fileReferences.map((ref) => definedJsonFields({ ...ref }));
  if (refs.symbolReferences?.length)
    inputs.symbolReferences = refs.symbolReferences.map((ref) => definedJsonFields({ ...ref }));

  return {
    prompt: invocation.prompt,
    inputs: Object.keys(inputs).length > 0 ? inputs : undefined,
  };
}
