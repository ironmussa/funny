/**
 * Native PR / Code Code Tour contracts.
 *
 * A codeTour belongs to a thread and guides a reviewer through a branch or
 * PR change with ordered steps, real `path:line` code references, risks and
 * callouts, Mermaid diagrams, interactive SVG node graphs, and persisted
 * reviewer progress.
 *
 * Browser-safe: zod schemas and pure helpers only.
 */

import { z } from 'zod';

// ── Limits ───────────────────────────────────────────────────────────────

export const CODE_TOUR_MAX_STEPS = 50;
export const CODE_TOUR_MAX_REFS_PER_STEP = 25;
export const CODE_TOUR_MAX_RISKS = 40;
export const CODE_TOUR_MAX_FLOW_NODES = 40;
export const CODE_TOUR_MAX_FLOW_EDGES = 80;
export const CODE_TOUR_MAX_MERMAID_LENGTH = 30_000;
export const CODE_TOUR_MAX_JSON_BYTES = 512 * 1024;

// ── Primitives ───────────────────────────────────────────────────────────

const id = z.string().trim().min(1).max(80);
const shortText = z.string().trim().min(1).max(200);
const mediumText = z.string().trim().min(1).max(600);
const longText = z.string().trim().min(1).max(6000);

export const CODE_TOUR_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type CodeTourSeverity = (typeof CODE_TOUR_SEVERITIES)[number];

export const CODE_TOUR_STEP_CATEGORIES = [
  'architecture',
  'logic',
  'data',
  'ui',
  'security',
  'test',
  'config',
] as const;
export type CodeTourStepCategory = (typeof CODE_TOUR_STEP_CATEGORIES)[number];

export const CODE_TOUR_NODE_KINDS = [
  'entry',
  'process',
  'data',
  'decision',
  'risk',
  'external',
] as const;
export type CodeTourNodeKind = (typeof CODE_TOUR_NODE_KINDS)[number];

// ── Code reference ───────────────────────────────────────────────────────

export const codeTourCodeRefSchema = z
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

export type CodeTourCodeRef = z.infer<typeof codeTourCodeRefSchema>;

// ── Risks & callouts ─────────────────────────────────────────────────────

export const codeTourRiskSchema = z
  .object({
    id,
    severity: z.enum(CODE_TOUR_SEVERITIES),
    title: shortText,
    detail: longText,
    ref: codeTourCodeRefSchema.optional(),
  })
  .strict();

export type CodeTourRisk = z.infer<typeof codeTourRiskSchema>;

// ── Diagrams ─────────────────────────────────────────────────────────────

export const codeTourMermaidDiagramSchema = z
  .object({
    title: shortText.optional(),
    chart: z.string().trim().min(1).max(CODE_TOUR_MAX_MERMAID_LENGTH),
  })
  .strict();

export type CodeTourMermaidDiagram = z.infer<typeof codeTourMermaidDiagramSchema>;

export const codeTourFlowNodeSchema = z
  .object({
    id,
    label: shortText,
    sublabel: z.string().trim().min(1).max(160).optional(),
    kind: z.enum(CODE_TOUR_NODE_KINDS).optional(),
    group: z.string().trim().min(1).max(80).optional(),
    ref: codeTourCodeRefSchema.optional(),
  })
  .strict();

export type CodeTourFlowNode = z.infer<typeof codeTourFlowNodeSchema>;

export const codeTourFlowEdgeSchema = z
  .object({
    from: id,
    to: id,
    label: z.string().trim().min(1).max(80).optional(),
    style: z.enum(['solid', 'dashed']).optional(),
  })
  .strict();

export type CodeTourFlowEdge = z.infer<typeof codeTourFlowEdgeSchema>;

export const codeTourFlowDiagramSchema = z
  .object({
    title: shortText.optional(),
    direction: z.enum(['LR', 'TD']).optional(),
    nodes: z.array(codeTourFlowNodeSchema).min(1).max(CODE_TOUR_MAX_FLOW_NODES),
    edges: z.array(codeTourFlowEdgeSchema).max(CODE_TOUR_MAX_FLOW_EDGES).default([]),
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

export type CodeTourFlowDiagram = z.infer<typeof codeTourFlowDiagramSchema>;

// ── Step & Document ──────────────────────────────────────────────────────

export const codeTourStepSchema = z
  .object({
    id,
    title: shortText,
    summary: longText,
    category: z.enum(CODE_TOUR_STEP_CATEGORIES).optional(),
    refs: z.array(codeTourCodeRefSchema).max(CODE_TOUR_MAX_REFS_PER_STEP).default([]),
    callouts: z.array(codeTourRiskSchema).max(CODE_TOUR_MAX_RISKS).optional(),
    mermaid: codeTourMermaidDiagramSchema.optional(),
    flow: codeTourFlowDiagramSchema.optional(),
  })
  .strict();

export type CodeTourStep = z.infer<typeof codeTourStepSchema>;

export const codeTourDocumentSchema = z
  .object({
    title: shortText,
    summary: longText,
    baseBranch: z.string().trim().min(1).max(200).optional(),
    headBranch: z.string().trim().min(1).max(200).optional(),
    prNumber: z.number().int().positive().optional(),
    overviewMermaid: codeTourMermaidDiagramSchema.optional(),
    overviewFlow: codeTourFlowDiagramSchema.optional(),
    risks: z.array(codeTourRiskSchema).max(CODE_TOUR_MAX_RISKS).default([]),
    steps: z.array(codeTourStepSchema).min(1).max(CODE_TOUR_MAX_STEPS),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const stepIds = new Set<string>();
    for (const step of doc.steps) {
      if (stepIds.has(step.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate codeTour step id "${step.id}"`,
          path: ['steps'],
        });
      }
      stepIds.add(step.id);
    }
  });

export type CodeTourDocument = z.infer<typeof codeTourDocumentSchema>;

// ── Reviewer progress ────────────────────────────────────────────────────

export const codeTourProgressSchema = z
  .object({
    checkedStepIds: z.array(id).max(CODE_TOUR_MAX_STEPS).default([]),
    checkedFiles: z.array(z.string().trim().min(1).max(500)).max(500).default([]),
    notes: z.record(id, mediumText).optional(),
  })
  .strict();

export type CodeTourProgress = z.infer<typeof codeTourProgressSchema>;

export const EMPTY_CODE_TOUR_PROGRESS: CodeTourProgress = {
  checkedStepIds: [],
  checkedFiles: [],
};

// ── API inputs & outputs ─────────────────────────────────────────────────

export const threadIdInput = z.object({ threadId: id }).strict();

export const saveCodeTourInput = z
  .object({
    threadId: id,
    document: codeTourDocumentSchema,
  })
  .strict();
export type SaveCodeTourInput = z.input<typeof saveCodeTourInput>;

export const updateCodeTourProgressInput = z
  .object({
    threadId: id,
    progress: codeTourProgressSchema,
  })
  .strict();
export type UpdateCodeTourProgressInput = z.input<typeof updateCodeTourProgressInput>;

export const generateCodeTourInput = z
  .object({
    threadId: id,
    prNumber: z.number().int().positive().optional(),
    prTitle: shortText.optional(),
    baseBranch: z.string().trim().min(1).max(200).optional(),
    headBranch: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type GenerateCodeTourInput = z.input<typeof generateCodeTourInput>;

export interface GeneratedCodeTourRun {
  generatorThreadId: string;
}

export interface CodeTourListItem {
  id: string;
  threadId: string;
  projectId: string | null;
  title: string;
  version: number;
  baseBranch?: string;
  headBranch?: string;
  prNumber?: number;
  stepCount: number;
  reviewedStepCount: number;
  fileCount: number;
  reviewedFileCount: number;
  riskCount: number;
  noteCount: number;
  createdAt: string;
  updatedAt: string;
}

export const listCodeToursQuery = z.object({ projectId: id.optional() }).strict();

export interface CodeTourRecord {
  id: string;
  threadId: string;
  projectId: string | null;
  title: string;
  version: number;
  document: CodeTourDocument;
  progress: CodeTourProgress;
  createdAt: string;
  updatedAt: string;
}

export const codeTourUpdatedEventDataSchema = z.object({
  codeTourId: z.string().min(1),
  title: z.string().min(1),
  version: z.number().int().positive(),
  stepCount: z.number().int().nonnegative(),
  riskCount: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
});

/** Persisted payload of a `code_tour:updated` thread event. */
export type CodeTourUpdatedEventData = z.infer<typeof codeTourUpdatedEventDataSchema>;

// ── Pure helpers ─────────────────────────────────────────────────────────

/** Unique repository-relative file paths referenced anywhere in a codeTour. */
export function codeTourReferencedFiles(doc: CodeTourDocument): string[] {
  const seen = new Set<string>();
  const add = (ref?: CodeTourCodeRef) => {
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

function allCallouts(doc: CodeTourDocument): CodeTourRisk[] {
  const items: CodeTourRisk[] = [...doc.risks];
  for (const step of doc.steps) {
    if (step.callouts) items.push(...step.callouts);
  }
  return items;
}

/** Total warning/critical risks across top-level risks and step callouts. */
export function codeTourRiskCount(doc: CodeTourDocument): number {
  return allCallouts(doc).filter((r) => r.severity !== 'info').length;
}

/** Total informational notes (`info`) across top-level risks and step callouts. */
export function codeTourNoteCount(doc: CodeTourDocument): number {
  return allCallouts(doc).filter((r) => r.severity === 'info').length;
}

/**
 * Preserve reviewer progress across codeTour regenerations by keeping
 * step IDs, file paths, and notes that still exist in the updated document.
 */
export function reconcileCodeTourProgress(
  doc: CodeTourDocument,
  previous: CodeTourProgress,
): CodeTourProgress {
  const validStepIds = new Set(doc.steps.map((s) => s.id));
  const validFiles = new Set(codeTourReferencedFiles(doc));
  const checkedStepIds = [...new Set(previous.checkedStepIds.filter((s) => validStepIds.has(s)))];
  const checkedFiles = [...new Set(previous.checkedFiles.filter((f) => validFiles.has(f)))];
  const notes = previous.notes
    ? Object.fromEntries(
        Object.entries(previous.notes).filter(([stepId]) => validStepIds.has(stepId)),
      )
    : undefined;
  const result: CodeTourProgress = { checkedStepIds, checkedFiles };
  if (notes && Object.keys(notes).length > 0) {
    result.notes = notes;
  }
  return result;
}

/** Format a code ref as `path:startLine-endLine` or `path:startLine` or `path`. */
export function formatCodeRef(ref: CodeTourCodeRef): string {
  if (ref.startLine === undefined) return ref.path;
  if (ref.endLine !== undefined && ref.endLine !== ref.startLine) {
    return `${ref.path}:${ref.startLine}-${ref.endLine}`;
  }
  return `${ref.path}:${ref.startLine}`;
}
