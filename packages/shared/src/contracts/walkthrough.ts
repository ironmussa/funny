/**
 * Native PR / Code Review Walkthrough contracts.
 *
 * A walkthrough belongs to a thread and guides a reviewer through a branch or
 * PR change with ordered steps, real `path:line` code references, risks and
 * callouts, Mermaid diagrams, interactive SVG node graphs, and persisted
 * reviewer progress.
 *
 * Browser-safe: zod schemas and pure helpers only.
 */

import { z } from 'zod';

// ── Limits ───────────────────────────────────────────────────────────────

export const WALKTHROUGH_MAX_STEPS = 50;
export const WALKTHROUGH_MAX_REFS_PER_STEP = 25;
export const WALKTHROUGH_MAX_RISKS = 40;
export const WALKTHROUGH_MAX_FLOW_NODES = 40;
export const WALKTHROUGH_MAX_FLOW_EDGES = 80;
export const WALKTHROUGH_MAX_MERMAID_LENGTH = 30_000;
export const WALKTHROUGH_MAX_JSON_BYTES = 512 * 1024;

// ── Primitives ───────────────────────────────────────────────────────────

const id = z.string().trim().min(1).max(80);
const shortText = z.string().trim().min(1).max(200);
const mediumText = z.string().trim().min(1).max(600);
const longText = z.string().trim().min(1).max(6000);

export const WALKTHROUGH_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type WalkthroughSeverity = (typeof WALKTHROUGH_SEVERITIES)[number];

export const WALKTHROUGH_STEP_CATEGORIES = [
  'architecture',
  'logic',
  'data',
  'ui',
  'security',
  'test',
  'config',
] as const;
export type WalkthroughStepCategory = (typeof WALKTHROUGH_STEP_CATEGORIES)[number];

export const WALKTHROUGH_NODE_KINDS = [
  'entry',
  'process',
  'data',
  'decision',
  'risk',
  'external',
] as const;
export type WalkthroughNodeKind = (typeof WALKTHROUGH_NODE_KINDS)[number];

// ── Code reference ───────────────────────────────────────────────────────

export const walkthroughCodeRefSchema = z
  .object({
    /** Repository-relative path (e.g. `packages/server/src/index.ts`). */
    path: z.string().trim().min(1).max(500),
    /** 1-indexed start line in the new/head file. */
    startLine: z.number().int().positive().max(1_000_000).optional(),
    /** 1-indexed end line (inclusive) in the new/head file. */
    endLine: z.number().int().positive().max(1_000_000).optional(),
    /** Optional short label or symbol name (e.g. `handleWebhook`). */
    label: z.string().trim().min(1).max(160).optional(),
  })
  .strict()
  .superRefine((ref, ctx) => {
    if (ref.startLine !== undefined && ref.endLine !== undefined && ref.endLine < ref.startLine) {
      ctx.addIssue({
        code: 'custom',
        message: 'endLine must be greater than or equal to startLine',
        path: ['endLine'],
      });
    }
  });

export type WalkthroughCodeRef = z.infer<typeof walkthroughCodeRefSchema>;

// ── Risks & callouts ─────────────────────────────────────────────────────

export const walkthroughRiskSchema = z
  .object({
    id,
    severity: z.enum(WALKTHROUGH_SEVERITIES),
    title: shortText,
    detail: longText,
    ref: walkthroughCodeRefSchema.optional(),
  })
  .strict();

export type WalkthroughRisk = z.infer<typeof walkthroughRiskSchema>;

// ── Diagrams ─────────────────────────────────────────────────────────────

export const walkthroughMermaidDiagramSchema = z
  .object({
    title: shortText.optional(),
    chart: z.string().trim().min(1).max(WALKTHROUGH_MAX_MERMAID_LENGTH),
  })
  .strict();

export type WalkthroughMermaidDiagram = z.infer<typeof walkthroughMermaidDiagramSchema>;

export const walkthroughFlowNodeSchema = z
  .object({
    id,
    label: shortText,
    sublabel: z.string().trim().min(1).max(160).optional(),
    kind: z.enum(WALKTHROUGH_NODE_KINDS).optional(),
    group: z.string().trim().min(1).max(80).optional(),
    ref: walkthroughCodeRefSchema.optional(),
  })
  .strict();

export type WalkthroughFlowNode = z.infer<typeof walkthroughFlowNodeSchema>;

export const walkthroughFlowEdgeSchema = z
  .object({
    from: id,
    to: id,
    label: z.string().trim().min(1).max(80).optional(),
    style: z.enum(['solid', 'dashed']).optional(),
  })
  .strict();

export type WalkthroughFlowEdge = z.infer<typeof walkthroughFlowEdgeSchema>;

export const walkthroughFlowDiagramSchema = z
  .object({
    title: shortText.optional(),
    direction: z.enum(['LR', 'TD']).optional(),
    nodes: z.array(walkthroughFlowNodeSchema).min(1).max(WALKTHROUGH_MAX_FLOW_NODES),
    edges: z.array(walkthroughFlowEdgeSchema).max(WALKTHROUGH_MAX_FLOW_EDGES).default([]),
  })
  .strict()
  .superRefine((diagram, ctx) => {
    const nodeIds = new Set<string>();
    for (const node of diagram.nodes) {
      if (nodeIds.has(node.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate flow node id "${node.id}"`,
          path: ['nodes'],
        });
      }
      nodeIds.add(node.id);
    }
    for (const [idx, edge] of diagram.edges.entries()) {
      if (!nodeIds.has(edge.from)) {
        ctx.addIssue({
          code: 'custom',
          message: `Edge references unknown source node "${edge.from}"`,
          path: ['edges', idx, 'from'],
        });
      }
      if (!nodeIds.has(edge.to)) {
        ctx.addIssue({
          code: 'custom',
          message: `Edge references unknown target node "${edge.to}"`,
          path: ['edges', idx, 'to'],
        });
      }
    }
  });

export type WalkthroughFlowDiagram = z.infer<typeof walkthroughFlowDiagramSchema>;

// ── Step & Document ──────────────────────────────────────────────────────

export const walkthroughStepSchema = z
  .object({
    id,
    title: shortText,
    summary: longText,
    category: z.enum(WALKTHROUGH_STEP_CATEGORIES).optional(),
    refs: z.array(walkthroughCodeRefSchema).max(WALKTHROUGH_MAX_REFS_PER_STEP).default([]),
    callouts: z.array(walkthroughRiskSchema).max(WALKTHROUGH_MAX_RISKS).optional(),
    mermaid: walkthroughMermaidDiagramSchema.optional(),
    flow: walkthroughFlowDiagramSchema.optional(),
  })
  .strict();

export type WalkthroughStep = z.infer<typeof walkthroughStepSchema>;

export const walkthroughDocumentSchema = z
  .object({
    title: shortText,
    summary: longText,
    baseBranch: z.string().trim().min(1).max(200).optional(),
    headBranch: z.string().trim().min(1).max(200).optional(),
    prNumber: z.number().int().positive().optional(),
    overviewMermaid: walkthroughMermaidDiagramSchema.optional(),
    overviewFlow: walkthroughFlowDiagramSchema.optional(),
    risks: z.array(walkthroughRiskSchema).max(WALKTHROUGH_MAX_RISKS).default([]),
    steps: z.array(walkthroughStepSchema).min(1).max(WALKTHROUGH_MAX_STEPS),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const stepIds = new Set<string>();
    for (const step of doc.steps) {
      if (stepIds.has(step.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate walkthrough step id "${step.id}"`,
          path: ['steps'],
        });
      }
      stepIds.add(step.id);
    }
  });

export type WalkthroughDocument = z.infer<typeof walkthroughDocumentSchema>;

// ── Reviewer progress ────────────────────────────────────────────────────

export const walkthroughProgressSchema = z
  .object({
    checkedStepIds: z.array(id).max(WALKTHROUGH_MAX_STEPS).default([]),
    checkedFiles: z.array(z.string().trim().min(1).max(500)).max(500).default([]),
    notes: z.record(id, mediumText).optional(),
  })
  .strict();

export type WalkthroughProgress = z.infer<typeof walkthroughProgressSchema>;

export const EMPTY_WALKTHROUGH_PROGRESS: WalkthroughProgress = {
  checkedStepIds: [],
  checkedFiles: [],
};

// ── API inputs & outputs ─────────────────────────────────────────────────

export const threadIdInput = z.object({ threadId: id }).strict();

export const saveWalkthroughInput = z
  .object({
    threadId: id,
    document: walkthroughDocumentSchema,
  })
  .strict();
export type SaveWalkthroughInput = z.input<typeof saveWalkthroughInput>;

export const updateWalkthroughProgressInput = z
  .object({
    threadId: id,
    progress: walkthroughProgressSchema,
  })
  .strict();
export type UpdateWalkthroughProgressInput = z.input<typeof updateWalkthroughProgressInput>;

export interface WalkthroughRecord {
  id: string;
  threadId: string;
  projectId: string | null;
  title: string;
  version: number;
  document: WalkthroughDocument;
  progress: WalkthroughProgress;
  createdAt: string;
  updatedAt: string;
}

export const walkthroughUpdatedEventDataSchema = z.object({
  walkthroughId: z.string().min(1),
  title: z.string().min(1),
  version: z.number().int().positive(),
  stepCount: z.number().int().nonnegative(),
  riskCount: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
});

/** Persisted payload of a `walkthrough:updated` thread event. */
export type WalkthroughUpdatedEventData = z.infer<typeof walkthroughUpdatedEventDataSchema>;

// ── Pure helpers ─────────────────────────────────────────────────────────

/** Unique repository-relative file paths referenced anywhere in a walkthrough. */
export function walkthroughReferencedFiles(doc: WalkthroughDocument): string[] {
  const seen = new Set<string>();
  const add = (ref?: WalkthroughCodeRef) => {
    if (ref?.path) seen.add(ref.path);
  };
  for (const risk of doc.risks) add(risk.ref);
  if (doc.overviewFlow) {
    for (const node of doc.overviewFlow.nodes) add(node.ref);
  }
  for (const step of doc.steps) {
    for (const ref of step.refs) add(ref);
    for (const callout of step.callouts ?? []) add(callout.ref);
    if (step.flow) {
      for (const node of step.flow.nodes) add(node.ref);
    }
  }
  return [...seen];
}

/** Total risks/callouts across top-level risks and step callouts. */
export function walkthroughRiskCount(doc: WalkthroughDocument): number {
  let total = doc.risks.length;
  for (const step of doc.steps) {
    total += step.callouts?.length ?? 0;
  }
  return total;
}

/**
 * Preserve reviewer progress across walkthrough regenerations by keeping
 * step IDs, file paths, and notes that still exist in the updated document.
 */
export function reconcileWalkthroughProgress(
  doc: WalkthroughDocument,
  previous: WalkthroughProgress,
): WalkthroughProgress {
  const validStepIds = new Set(doc.steps.map((s) => s.id));
  const validFiles = new Set(walkthroughReferencedFiles(doc));
  const checkedStepIds = [...new Set(previous.checkedStepIds.filter((s) => validStepIds.has(s)))];
  const checkedFiles = [...new Set(previous.checkedFiles.filter((f) => validFiles.has(f)))];
  const notes = previous.notes
    ? Object.fromEntries(
        Object.entries(previous.notes).filter(([stepId]) => validStepIds.has(stepId)),
      )
    : undefined;
  const result: WalkthroughProgress = { checkedStepIds, checkedFiles };
  if (notes && Object.keys(notes).length > 0) {
    result.notes = notes;
  }
  return result;
}

/** Format a code ref as `path:startLine-endLine` or `path:startLine` or `path`. */
export function formatCodeRef(ref: WalkthroughCodeRef): string {
  if (ref.startLine === undefined) return ref.path;
  if (ref.endLine !== undefined && ref.endLine !== ref.startLine) {
    return `${ref.path}:${ref.startLine}-${ref.endLine}`;
  }
  return `${ref.path}:${ref.startLine}`;
}
