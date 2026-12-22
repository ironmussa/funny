/**
 * Runtime workflow routes.
 *
 * Workflow YAML is a project artifact under `.funny/workflows/*.yaml`.
 * The runtime validates and saves those files, then delegates execution to
 * the pipeline dispatcher.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { resolveInCheckout } from '@funny/core/git';
import {
  WORKFLOW_DIFFERS,
  type WorkflowDefinitionResponse,
  type WorkflowDiagnostic,
  type WorkflowListResponse,
  type WorkflowSaveResponse,
  type WorkflowValidateResponse,
} from '@funny/shared/types/workflows';
import {
  loadWorkflowCatalog,
  parseWorkflowYaml,
  workflowToGraph,
  type ParsedWorkflow,
  type WorkflowCatalogEntry,
} from '@funny/workflows';
import { Hono } from 'hono';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { workflowDigest } from '../pipelines/yaml-loader.js';
import { unattendedModeIssues } from '../services/pipeline-agent-options.js';
import { getPipelineDispatcher } from '../services/pipeline-dispatcher-bootstrap.js';
import { isSandboxRunner } from '../services/sandbox-runner.js';
import { getServices } from '../services/service-registry.js';
import { runsInSandbox } from '../services/thread-context.js';
import * as tm from '../services/thread-manager.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resultToResponse } from '../utils/result-response.js';
import { requireProject } from '../utils/route-helpers.js';

export const workflowRuntimeRoutes = new Hono<HonoEnv>();

const NS = 'workflow-routes';
const workflowNameSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);

const validateSchema = z.object({
  yaml: z.string().min(1),
});

const saveSchema = z.object({
  projectId: z.string().min(1),
  yaml: z.string().min(1),
});

const runSchema = z.object({
  threadId: z.string().min(1),
  prompt: z.string().optional(),
  inputs: z.record(z.string(), z.json()).optional(),
  /** The definition the member was shown (`WorkflowSummary.digest`). */
  digest: z.string().optional(),
});

/** The run request's workflow inputs, as the caller sent them. */
type WorkflowRunInputs = NonNullable<z.infer<typeof runSchema>['inputs']>;

workflowRuntimeRoutes.get('/', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthenticated' }, 401);

  const projectId = c.req.query('projectId');
  if (!projectId) return c.json({ error: 'projectId is required' }, 400);

  const projectResult = await requireProject(projectId, userId, c.get('organizationId'));
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  const catalog = await loadWorkflowCatalog({ repoRoot: projectResult.value.path });
  const body: WorkflowListResponse = {
    workflows: [...catalog.workflows.values()]
      .map((entry) => summaryOf(entry, catalog.workflows))
      .sort((a, b) => a.name.localeCompare(b.name)),
    warnings: catalog.warnings,
  };
  return c.json(body);
});

workflowRuntimeRoutes.get('/:name', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthenticated' }, 401);

  const name = c.req.param('name');
  if (!workflowNameSchema.safeParse(name).success) {
    return c.json({ error: 'Invalid workflow name' }, 400);
  }

  const projectId = c.req.query('projectId');
  if (!projectId) return c.json({ error: 'projectId is required' }, 400);

  const projectResult = await requireProject(projectId, userId, c.get('organizationId'));
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  // With a thread: the definition its checkout has, which is what a run there executes.
  const threadId = c.req.query('threadId');
  const checkout = threadId
    ? await ownThreadCheckout(threadId, projectId, userId)
    : ok(projectResult.value.path);
  if (checkout.isErr()) return c.json({ error: checkout.error }, 404);

  const catalog = await loadWorkflowCatalog({ repoRoot: checkout.value });
  const entry = catalog.workflows.get(name);
  if (!entry) return c.json({ error: 'Workflow not found' }, 404);

  return c.json(definitionOf(entry, catalog.workflows));
});

workflowRuntimeRoutes.post('/validate', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthenticated' }, 401);

  const raw = await c.req.json().catch(() => null);
  const parsed = validateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body', issues: issueMessages(parsed.error) }, 400);
  }

  return c.json(validateWorkflowYaml(parsed.data.yaml));
});

workflowRuntimeRoutes.put('/:name', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthenticated' }, 401);

  const name = c.req.param('name');
  if (!workflowNameSchema.safeParse(name).success) {
    return c.json({ error: 'Invalid workflow name' }, 400);
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = saveSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body', issues: issueMessages(parsed.error) }, 400);
  }

  const validation = validateWorkflowYaml(parsed.data.yaml);
  if (!validation.ok || !validation.parsed) return c.json(validation, 400);

  // SAFETY: validateWorkflowYaml (below) sets `parsed` only to the
  // ParsedWorkflow that parseWorkflowYaml returned; the shared response type
  // says `unknown` so the client need not import @funny/workflows.
  const workflow = validation.parsed as ParsedWorkflow;
  if (workflow.name !== name) {
    return c.json(
      {
        ok: false,
        diagnostics: [{ path: 'name', message: `Workflow name must match route name "${name}"` }],
      },
      400,
    );
  }

  const projectResult = await requireProject(
    parsed.data.projectId,
    userId,
    c.get('organizationId'),
  );
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  const workflowDir = path.join(projectResult.value.path, '.funny', 'workflows');
  const filePath = path.join(workflowDir, `${name}.yaml`);
  const target = resolveInCheckout(projectResult.value.path, filePath);
  if (target.isErr()) return resultToResponse(c, target);
  await mkdir(workflowDir, { recursive: true });
  await writeFile(filePath, parsed.data.yaml, 'utf8');

  const catalog = await loadWorkflowCatalog({ repoRoot: projectResult.value.path });
  const entry = catalog.workflows.get(name);
  if (!entry) return c.json({ error: 'Saved workflow could not be reloaded' }, 500);

  const body: WorkflowSaveResponse = { ok: true, workflow: definitionOf(entry, catalog.workflows) };
  return c.json(body);
});

/** What the run works on: the owner's text, else what the thread was started with. */
function runPrompt(
  sent: string | undefined,
  thread: { initialPrompt?: string | null; title?: string | null },
): string {
  return sent?.trim() || thread.initialPrompt?.trim() || thread.title?.trim() || 'Continue.';
}

/** The checkout a workflow of `thread` runs in, or why there is none. */
async function threadCheckout(
  thread: { projectId: string; worktreePath?: string | null },
  userId: string,
): Promise<Result<string, string>> {
  if (thread.worktreePath) return ok(thread.worktreePath);
  const project = await getServices().projects.resolveProjectPath(thread.projectId, userId);
  return project.mapErr((error) => error.message);
}

/** The checkout of the caller's own thread of the project, or why it shows none. */
async function ownThreadCheckout(
  threadId: string,
  projectId: string,
  userId: string,
): Promise<Result<string, string>> {
  const thread = await tm.getThread(threadId);
  if (!thread || thread.userId !== userId || thread.projectId !== projectId) {
    return err('Thread not found');
  }
  return threadCheckout(thread, userId);
}

/** The definition the member sees without a thread: the project checkout's, or null when it has none. */
async function projectDigest(
  projectId: string,
  userId: string,
  name: string,
): Promise<string | null> {
  const project = await getServices().projects.resolveProjectPath(projectId, userId);
  if (project.isErr()) return null;
  const { workflows } = await loadWorkflowCatalog({ repoRoot: project.value });
  return workflows.has(name) ? workflowDigest(workflows, name) : null;
}

workflowRuntimeRoutes.post('/:name/run', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthenticated' }, 401);

  const name = c.req.param('name');
  if (!workflowNameSchema.safeParse(name).success) {
    return c.json({ error: 'Invalid workflow name' }, 400);
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = runSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body', issues: issueMessages(parsed.error) }, 400);
  }

  const thread = await tm.getThread(parsed.data.threadId);
  if (!thread) return c.json({ error: 'Thread not found' }, 404);
  if (thread.userId && thread.userId !== userId) return c.json({ error: 'Forbidden' }, 403);
  // Its commands would run in the owner's own checkout.
  if (runsInSandbox(thread) && !isSandboxRunner()) {
    return c.json({ error: 'This thread runs in its own sandbox: the workflow must too' }, 409);
  }

  const checkout = await threadCheckout(thread, userId);
  if (checkout.isErr()) return c.json({ error: checkout.error }, 400);
  const cwd = checkout.value;

  const catalog = await loadWorkflowCatalog({ repoRoot: cwd });
  const entry = catalog.workflows.get(name);
  if (!entry) return c.json({ error: 'Workflow not found' }, 404);

  const digest = workflowDigest(catalog.workflows, name);
  if (digest !== (parsed.data.digest ?? (await projectDigest(thread.projectId, userId, name)))) {
    return c.json(
      {
        code: WORKFLOW_DIFFERS,
        error: `This thread's checkout has its own version of the workflow "${name}" (${entry.filePath})`,
      },
      409,
    );
  }

  const effectivePrompt = runPrompt(parsed.data.prompt, thread);
  const inputs = { prompt: effectivePrompt, threadId: thread.id, ...parsed.data.inputs };
  const missing = requiredInputsMissing(entry.workflow, inputs);
  if (missing.length > 0) {
    return c.json(
      {
        error: 'Missing required workflow inputs',
        diagnostics: missing.map((input) => ({
          path: `inputs.${input}`,
          message: `Input "${input}" is required`,
        })),
      },
      400,
    );
  }

  const result = await getPipelineDispatcher().dispatch({
    threadId: thread.id,
    projectId: thread.projectId,
    userId,
    cwd,
    prompt: effectivePrompt,
    pipelineName: name,
    inputs,
    expectedDigest: digest,
  });

  if (!result.ok) {
    log.warn('Workflow dispatch failed', {
      namespace: NS,
      workflowName: name,
      threadId: thread.id,
      userId,
      error: result.error.message,
    });
    return c.json({ error: result.error.message }, 502);
  }

  return c.json({
    runId: result.handle.pipelineRunId,
    pipelineRunId: result.handle.pipelineRunId,
  });
});

workflowRuntimeRoutes.post('/runs/:runId/cancel', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthenticated' }, 401);

  const runId = c.req.param('runId');
  const handle = getPipelineDispatcher().getActive(runId);
  if (!handle) return c.json({ ok: true, found: false });
  handle.abort();
  return c.json({ ok: true, found: true });
});

type Catalog = ReadonlyMap<string, WorkflowCatalogEntry>;

function definitionOf(entry: WorkflowCatalogEntry, catalog: Catalog): WorkflowDefinitionResponse {
  return {
    summary: summaryOf(entry, catalog),
    yaml: entry.yaml,
    parsed: entry.workflow,
    graph: workflowToGraph(entry.workflow),
    diagnostics: asWarnings([...entry.warnings, ...unattendedModeIssues(entry.workflow)]),
  };
}

function summaryOf(entry: WorkflowCatalogEntry, catalog: Catalog) {
  return {
    name: entry.name,
    description: entry.workflow.description,
    source: entry.source,
    filePath: entry.source === 'user' ? entry.filePath : undefined,
    hasOverride: entry.source === 'user',
    digest: workflowDigest(catalog, entry.name),
  };
}

function validateWorkflowYaml(yaml: string): WorkflowValidateResponse {
  const result = parseWorkflowYaml(yaml);
  if (!result.ok) {
    return {
      ok: false,
      diagnostics: result.error.issues.length
        ? result.error.issues
        : [{ path: '(root)', message: result.error.message }],
    };
  }
  return {
    ok: true,
    parsed: result.workflow,
    graph: workflowToGraph(result.workflow),
    diagnostics: asWarnings([...result.warnings, ...unattendedModeIssues(result.workflow)]),
  };
}

/** Parse warnings as diagnostics that block neither saving nor running. */
function asWarnings(
  issues: ReadonlyArray<{ path: string; message: string }>,
): WorkflowDiagnostic[] {
  return issues.map((issue) => ({ ...issue, severity: 'warning' }));
}

function requiredInputsMissing(workflow: ParsedWorkflow, inputs: WorkflowRunInputs): string[] {
  return Object.entries(workflow.inputs ?? {})
    .filter(([, def]) => def.required === true)
    .map(([name]) => name)
    .filter((name) => inputs[name] === undefined || inputs[name] === null || inputs[name] === '');
}

function issueMessages(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}
