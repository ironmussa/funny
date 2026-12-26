/**
 * @domain subdomain: Shared Kernel
 * @domain type: value-object
 * @domain layer: domain
 */

import { WORKSPACE_CLEANUP_REASONS } from '@funny/shared/activities';
import { factoryStageEnvironmentSchema } from '@funny/shared/contracts/factory-definition';
import { threadMessageDeliverySchema } from '@funny/shared/contracts/thread-messages';
import { validationErr, type DomainError } from '@funny/shared/errors';
import type { JsonValue } from '@funny/shared/json-validation';
import { DEFAULT_PROVIDER, MODEL_REGISTRY, providerModelProblem } from '@funny/shared/models';
import { MAX_ROLE_INPUT_LENGTH, MAX_ROLE_INPUTS, ROLE_INPUT_NAME } from '@funny/shared/role-inputs';
import { isThreadId } from '@funny/shared/thread-id';
import { toolPolicyIdSchema } from '@funny/shared/tool-policy';
import { ok, err, type Result } from 'neverthrow';
import { z } from 'zod';

// ── Enums ────────────────────────────────────────────────────────

/** Build a zod enum from the keys of a MODEL_REGISTRY sub-map. */
function registryEnum<P extends keyof typeof MODEL_REGISTRY>(provider: P) {
  // SAFETY: the providers this is called with (claude, codex,
  // gemini) each list at least one model in MODEL_REGISTRY, so the key
  // list is non-empty, as z.enum's tuple type expects.
  const keys = Object.keys(MODEL_REGISTRY[provider]) as [string, ...string[]];
  return z.enum(keys);
}

export const threadModeSchema = z.enum(['local', 'worktree']);
const threadRuntimeSchema = z.enum(['local', 'remote']);
// Open at the boundary: any non-empty provider id is accepted so a
// runtime-registered / runner-advertised provider (provider-manifest-loader)
// is not blocked by a compile-time enum. Resolution falls through the runtime
// `providerRegistry`. The stricter "must be a built-in OR a provider the user's
// runner advertises" membership check is layered on the server once the
// advertised set exists (provider-manifest-loader §3). Output is `string`,
// which is assignable to the widened `AgentProvider`.
export const agentProviderSchema = z.string().min(1);
const claudeModelSchema = registryEnum('claude');
const codexModelSchema = registryEnum('codex');
const geminiModelSchema = registryEnum('gemini');
// Pi's catalog is discovered at runtime from the Pi SDK (see pi-sdk.ts), so
// the static registry only carries a `default` sentinel. Accept any non-empty
// string here — `resolveModelId` already passes pi values through unchanged
// and the Pi SDK itself rejects unknown model IDs at session time.
const piModelSchema = z.string().min(1);
// Cursor's catalog is dynamic too (see cursor-discover.ts) — same shape as pi.
const cursorModelSchema = z.string().min(1);
// opencode's catalog is dynamic too (see opencode-discover.ts) — same shape as pi.
const opencodeModelSchema = z.string().min(1);
// Antigravity (`agy`) discovers its catalog at runtime too (`session/new`, read by acp-discover.ts).
const antigravityModelSchema = z.string().min(1);
// Grok (`grok agent stdio`) lists its models at runtime too.
const grokModelSchema = z.string().min(1);
const agentModelSchema = z.union([
  claudeModelSchema,
  codexModelSchema,
  geminiModelSchema,
  piModelSchema,
  cursorModelSchema,
  opencodeModelSchema,
  antigravityModelSchema,
  grokModelSchema,
]);

/**
 * Cross-field validator: ensures `model` is valid for the given `provider`.
 * Pi accepts any non-empty string (catalog is dynamic); other providers must
 * use a key from their static registry.
 */
function validateProviderModel(
  data: { provider?: string; model?: string },
  ctx: z.RefinementCtx,
): void {
  const problem = providerModelProblem(data.provider, data.model);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['model'], message: problem });
}
export const permissionModeSchema = z.enum(['plan', 'auto', 'autoEdit', 'confirmEdit', 'ask']);
export const threadStageSchema = z.enum([
  'backlog',
  'planning',
  'in_progress',
  'review',
  'done',
  'archived',
]);
const threadSourceSchema = z.enum([
  'web',
  'chrome_extension',
  'api',
  'automation',
  'ingest',
  'factory',
  'factory-setup',
  'agent-spawn',
]);

// ── Image attachment ─────────────────────────────────────────────

export const imageAttachmentSchema = z.object({
  type: z.literal('image'),
  source: z.object({
    type: z.literal('base64'),
    media_type: z.enum(['image/jpeg', 'image/png', 'image/gif', 'image/webp']),
    data: z.string().max(10_000_000), // ~7.5MB binary after base64 decode
  }),
});

// ── File references ──────────────────────────────────────────────

const fileReferenceSchema = z.object({
  path: z.string().min(1),
});

// ── File uploads (drag-drop / picker attachments) ────────────────

// Base64 payload upper bound — ~40 MB encoded ≈ 30 MB binary, which
// safely covers the largest `uploadMaxBytes` across providers (25 MB
// for Claude). Per-provider tier enforcement happens in upload.ts.
const MAX_BASE64_LENGTH = 40 * 1024 * 1024;

/** Shape of a staged-upload id (`randomUUID()`), see services/thread-service/staged-uploads.ts. */
export const STAGED_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const uploadFileSchema = z.object({
  provider: agentProviderSchema,
  filename: z.string().min(1).max(255),
  contentBase64: z.string().min(1).max(MAX_BASE64_LENGTH),
});

const symbolReferenceSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  kind: z.string().min(1),
  line: z.number().int().min(1),
  endLine: z.number().int().min(1).optional(),
});

/**
 * Security ME-3: regex for git ref / hash arguments that are passed
 * positionally to `git checkout` / `revert` / `reset` / `cherry-pick`. The
 * route layer takes these from the request body, and previously had no
 * schema — a value like `--force` or `-d branch` would be interpreted by
 * git as a flag rather than a ref.
 *
 * The regex matches the characters git itself allows in ref names plus
 * commit hashes (`^/~@:` for special refs like `HEAD^`, `origin/foo`,
 * `branch@{1}`, `commit:path`). Trailing whitespace / control chars are
 * rejected. Leading `-` is forbidden by the `.refine` so flag injection
 * (the actual exploit class) is closed.
 */
export const gitRefSchema = z
  .string()
  .min(1, 'ref is required')
  .max(255, 'ref is too long')
  .regex(
    /^[A-Za-z0-9._/@^~:{}=-]+$/,
    'ref contains characters that are not valid in a git ref or commit hash',
  )
  .refine((s) => !s.startsWith('-'), 'ref must not start with "-"');

/**
 * Security M7: a branch name taken from a request body (`baseBranch`) and later
 * passed positionally to `git branch --merged`, `git merge-base`,
 * `git rev-list`, `git diff`, `git fetch` and `git checkout`. Rejects a leading
 * `-` (flag injection such as `--output=/tmp/x`), whitespace and control
 * characters. Looser than {@link gitRefSchema} on purpose so non-ASCII branch
 * names keep working. An empty string still means "not set".
 */
const branchNameSchema = z
  .string()
  .min(1, 'branch is required')
  .max(255, 'branch is too long')
  .refine((s) => !s.startsWith('-'), 'branch must not start with "-"')
  // eslint-disable-next-line no-control-regex -- rejecting control chars is the point
  .refine((s) => !/[\s\x00-\x1f\x7f]/.test(s), 'branch contains invalid characters');
export const optionalBaseBranchSchema = branchNameSchema.or(z.literal('')).optional();

// ── Request body schemas ─────────────────────────────────────────

export const createProjectSchema = z.object({
  name: z.string().min(1, 'name is required'),
  path: z.string().min(1, 'path is required'),
});

const followUpModeSchema = z.enum(['interrupt', 'queue', 'steer']);

export const updateProjectSchema = z
  .object({
    name: z.string().min(1, 'name is required').optional(),
    color: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/, 'color must be a valid hex color (#RRGGBB)')
      .nullable()
      .optional(),
    followUpMode: followUpModeSchema.optional(),
    fastMode: z.boolean().optional(),
    redirectChecks: z.boolean().optional(),
    defaultProvider: agentProviderSchema.nullable().optional(),
    defaultModel: agentModelSchema.nullable().optional(),
    defaultMode: threadModeSchema.nullable().optional(),
    defaultPermissionMode: permissionModeSchema.nullable().optional(),
    defaultBranch: z.string().nullable().optional(),
    urls: z.array(z.string().url()).nullable().optional(),
    systemPrompt: z.string().max(50000).nullable().optional(),
    launcherUrl: z.string().url().nullable().optional(),
  })
  .superRefine((data, ctx) => {
    validateProviderModel(
      { provider: data.defaultProvider ?? undefined, model: data.defaultModel ?? undefined },
      ctx,
    );
  });

/** What a read-only agent reads besides its checkout (`agent-startup/role-inputs.ts`). */
const roleInputsSchema = z
  .record(z.string().regex(ROLE_INPUT_NAME), z.string().max(MAX_ROLE_INPUT_LENGTH))
  .refine(
    (inputs) => Object.keys(inputs).length <= MAX_ROLE_INPUTS,
    `At most ${MAX_ROLE_INPUTS} role inputs`,
  );

const effortLevelSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

/** Tool policy + attachments accepted by every request that runs the agent. */
const agentRunInputFields = {
  /**
   * Accepted for clients from before `agent-tool-policy` and never used: a
   * thread's tools come from the policy stored on it, not from a request.
   */
  allowedTools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
  /**
   * Lists a trusted creator on the server (an automation, a factory step) sets
   * for this start, on top of the thread's policy. The server refuses the
   * field on a browser's request.
   */
  toolOverride: z
    .object({
      allowedTools: z.array(z.string()).optional(),
      disallowedTools: z.array(z.string()).optional(),
    })
    .optional(),
  fileReferences: z.array(fileReferenceSchema).max(20).optional(),
  symbolReferences: z.array(symbolReferenceSchema).max(20).optional(),
  /** Ids returned by POST /api/uploads/staging, adopted into the thread. */
  stagedUploads: z.array(z.string().regex(STAGED_ID_RE)).max(20).optional(),
};

function hasPromptAttachments(data: {
  images?: unknown[];
  fileReferences?: unknown[];
  symbolReferences?: unknown[];
  stagedUploads?: unknown[];
}): boolean {
  return Boolean(
    data.images?.length ||
    data.fileReferences?.length ||
    data.symbolReferences?.length ||
    data.stagedUploads?.length,
  );
}

/** `holdAgent` prepares a new worktree: refused for a local thread or an existing worktree. */
function refuseHoldWithoutNewWorktree(
  data: { holdAgent?: boolean; mode: string; worktreePath?: string },
  ctx: z.RefinementCtx,
): void {
  if (!data.holdAgent || (data.mode === 'worktree' && !data.worktreePath)) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message: 'holdAgent needs a new worktree (mode worktree, no worktreePath)',
    path: ['holdAgent'],
  });
}

export const createThreadSchema = z
  .object({
    /**
     * The new thread's id, chosen by the client (openspec `optimistic-thread-create`).
     * The server checked it is unused before routing here. Absent: one is minted.
     */
    id: z.string().refine(isThreadId, 'invalid thread id').optional(),
    /**
     * Project the thread belongs to. Null only for scratch threads
     * (`isScratch === true`). Defense in depth — the server route
     * normalizes the body before proxying.
     */
    projectId: z.string().min(1).nullable(),
    /** True for lightweight projectless threads. */
    isScratch: z.boolean().default(false),
    title: z.string().max(500).default(''),
    mode: threadModeSchema,
    runtime: threadRuntimeSchema.default('local'),
    // No defaults: `resolveRunDefaults` falls back to the PROJECT's defaults
    // before the global ones. A default here would always win and hide the
    // project's choice (callers that send none, like the issue factory).
    provider: agentProviderSchema.optional(),
    model: agentModelSchema.optional(),
    permissionMode: permissionModeSchema.optional(),
    effort: effortLevelSchema.optional(),
    source: threadSourceSchema.default('web'),
    baseBranch: optionalBaseBranchSchema,
    /**
     * Start a new worktree from the remote's copy of `baseBranch`
     * (`origin/<baseBranch>`, fetched first) instead of the local branch. The
     * issue factory sends it so a run's pull request holds the agent's commits
     * only, whatever the project checkout has checked out or not yet pushed.
     */
    baseFromRemote: z.boolean().optional(),
    /**
     * Start a new worktree from the head of the remote's default branch as it
     * is now, whole (no `worktree.exclude`): the thread fails when it cannot
     * be fetched. In place of `baseBranch`. An automation's runs send it.
     */
    fromDefaultBranch: z.boolean().optional(),
    /**
     * The worktree must be on `branch`: when another worktree has it checked
     * out, the thread is refused (409) instead of put on a branch named from
     * its title. The issue factory sends it: each later step is refused on any
     * other branch, so a thread on another one could never go on.
     */
    requireBranch: z.boolean().optional(),
    /**
     * A new worktree's agent does not start when a `postCreate` command still
     * fails after its retries: the thread fails, saying which (openspec
     * worktree-setup-queue). The issue factory sends it for implementing threads.
     */
    requireSetup: z.boolean().optional(),
    /**
     * Prepare the new worktree and wait as `idle`, without starting the agent
     * or storing the prompt as a message: its first message starts it. Implies
     * `requireSetup`. The issue factory sends it so a run waiting for its
     * setup holds no agent slot. Worktree mode only.
     */
    holdAgent: z.boolean().optional(),
    /**
     * The agent may only read, at this start and every later one (stored on
     * the thread, `threads.read_only`): the issue factory's reviewer, triage
     * and sentinel. Claude or Codex only; see `readOnly` in `@funny/core`.
     */
    readOnly: z.boolean().optional(),
    /**
     * The thread's tool policy (openspec `agent-tool-policy`): what its agent
     * is offered and may call, copied onto the thread. Absent: Default, the
     * owner's per-tool permissions as stored now.
     */
    toolPolicy: toolPolicyIdSchema.optional(),
    /**
     * The secrets and hosts the agent's factory stage allows it, stored on the
     * thread and held at every start (`stageNetworkOf`). Only the server's
     * factory sends it.
     */
    stageEnvironment: factoryStageEnvironmentSchema.optional(),
    /**
     * Files the read-only agent reads besides its checkout (the issue's text):
     * written outside the checkout and named in `FUNNY_ROLE_INPUTS`, see
     * `agent-startup/role-inputs.ts`. Only with `readOnly`.
     */
    roleInputs: roleInputsSchema.optional(),
    /**
     * The worktree's branch name (worktree mode only). The issue factory sends
     * the run's branch so the thread, its worktree and the pull request share
     * one branch. Absent, or already present in the repository: a name is
     * generated from the title.
     */
    branch: branchNameSchema.optional(),
    prompt: z.string().max(500_000),
    images: z.array(imageAttachmentSchema).max(10).optional(),
    ...agentRunInputFields,
    worktreePath: z.string().optional(),
    parentThreadId: z.string().optional(),
    designId: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.prompt.length === 0 && !hasPromptAttachments(data)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'prompt is required',
        path: ['prompt'],
      });
    }
    // A model sent without a provider is a DEFAULT_PROVIDER model (the service
    // resolves it the same way); with neither, both come from the project.
    validateProviderModel(
      { provider: data.provider ?? (data.model ? DEFAULT_PROVIDER : undefined), model: data.model },
      ctx,
    );
    refuseHoldWithoutNewWorktree(data, ctx);
    if (data.isScratch && data.projectId != null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'scratch threads cannot have a projectId',
        path: ['projectId'],
      });
    }
    if (!data.isScratch && data.projectId == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'projectId is required for non-scratch threads',
        path: ['projectId'],
      });
    }
    if (data.isScratch && data.mode !== 'local') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'scratch threads must use mode = local',
        path: ['mode'],
      });
    }
    refuseRoleInputsWithoutReadOnly(data, ctx);
  });

/** Role inputs are what a read-only agent reads besides its checkout: nothing else gets them. */
function refuseRoleInputsWithoutReadOnly(
  data: { roleInputs?: Record<string, string>; readOnly?: boolean },
  ctx: z.RefinementCtx,
): void {
  if (!data.roleInputs || data.readOnly) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message: 'role inputs are only for read-only threads',
    path: ['roleInputs'],
  });
}

export const createIdleThreadSchema = z.object({
  /**
   * The new thread's id, chosen by the client (openspec `optimistic-thread-create`).
   * The server checked it is unused before routing here. Absent: one is minted.
   */
  id: z.string().refine(isThreadId, 'invalid thread id').optional(),
  projectId: z.string().min(1),
  title: z.string().min(1, 'title is required'),
  mode: threadModeSchema,
  source: threadSourceSchema.default('web'),
  branch: branchNameSchema.optional(),
  baseBranch: optionalBaseBranchSchema,
  baseFromRemote: z.boolean().optional(),
  prepareWorktree: z.boolean().optional(),
  prompt: z.string().optional(),
  images: z.array(imageAttachmentSchema).optional(),
  fileReferences: z.array(fileReferenceSchema).max(20).optional(),
  stagedUploads: z.array(z.string().regex(STAGED_ID_RE)).max(20).optional(),
  stage: z.enum(['backlog', 'planning']).default('backlog'),
  designId: z.string().optional(),
});

export const sendMessageSchema = z
  .object({
    content: z.string().max(500_000),
    provider: agentProviderSchema.optional(),
    model: agentModelSchema.optional(),
    permissionMode: permissionModeSchema.optional(),
    effort: effortLevelSchema.optional(),
    images: z.array(imageAttachmentSchema).optional(),
    ...agentRunInputFields,
    baseBranch: optionalBaseBranchSchema,
    forceQueue: z.boolean().optional(),
    /**
     * A sandbox thread's role inputs come with its first message (the server
     * creates its row). Written only for a read-only thread.
     */
    roleInputs: roleInputsSchema.optional(),
    /**
     * The branch the thread's worktree must be on for this message to run (the
     * issue factory sends its run's branch). A worktree checked out on another
     * branch refuses it with 409, so the agent never pushes the wrong branch.
     */
    expectedBranch: branchNameSchema.optional(),
    /** A never-answered earlier prompt the agent sees before `content` (sandbox retry). */
    precedingPrompt: z.string().max(500_000).optional(),
    /** The images of that earlier prompt: the agent sees them, they are not saved again. */
    precedingImages: z.array(imageAttachmentSchema).max(10).optional(),
    /** The id of this message when the server already saved it (sandbox thread's first message). */
    savedMessageId: z.string().min(1).max(64).optional(),
    /**
     * A message from another thread of the owner (thread-to-thread-messages).
     * Only the server's own delivery sets it: the server's route refuses it from
     * a browser (`refuseForgedThreadMessage`).
     */
    threadMessage: threadMessageDeliverySchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.content.length === 0 && !hasPromptAttachments(data)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'content is required',
        path: ['content'],
      });
    }
    validateProviderModel(data, ctx);
  });

export const updateQueuedMessageSchema = z.object({
  content: z.string().min(1, 'content is required'),
});

export const updateToolCallOutputSchema = z.object({
  output: z.string().min(1, 'output is required'),
});

export const forkThreadSchema = z.object({
  messageId: z.string().min(1, 'messageId is required'),
  title: z.string().max(500).optional(),
});

export const rewindCodeSchema = z.object({
  messageId: z.string().min(1, 'messageId is required'),
});

export const forkAndRewindSchema = forkThreadSchema;

export const convertToWorktreeSchema = z.object({
  baseBranch: optionalBaseBranchSchema,
});

export const checkoutHashSchema = z.object({ hash: gitRefSchema });
export const revertCommitSchema = z.object({ hash: gitRefSchema });
export const resetHardSchema = z.object({ hash: gitRefSchema });
export const cherryPickSchema = z.object({ hash: gitRefSchema });
/** Push a specific local branch to origin. `branch` shares the git-ref grammar. */
export const pushBranchSchema = z.object({ branch: gitRefSchema });
/** A conversation on screen starts, renews or ends its lease on the thread's checkout. */
export const followCheckoutSchema = z.object({
  viewerId: z.string().min(1).max(100),
  open: z.boolean(),
});
/** Create a branch `name` at `startPoint` (a commit hash / ref) and switch to it. */
export const createBranchSchema = z.object({ name: gitRefSchema, startPoint: gitRefSchema });

export const stageFilesSchema = z.object({
  paths: z.array(z.string()).min(1, 'paths must not be empty'),
});

export const stagePatchSchema = z.object({
  patch: z.string().min(1, 'patch must not be empty').max(5_000_000),
});

export const resolveConflictSchema = z.object({
  filePath: z.string().min(1, 'filePath is required'),
  blockIndex: z.number().int().min(0, 'blockIndex must be non-negative'),
  resolution: z.enum(['ours', 'theirs', 'both']),
});

export const commitSchema = z.object({
  message: z.string().min(1, 'message is required').max(50_000),
  amend: z.boolean().default(false),
  noVerify: z.boolean().default(false),
});

/** `files` empty or absent stashes everything. */
export const stashSchema = z.object({
  files: z.array(z.string().min(1, 'files must not contain empty paths')).optional(),
});

/** Index into the project's enabled pre-commit hooks; the upper bound is checked against them. */
export const runHookCommandSchema = z.object({
  hookIndex: z
    .number({ error: 'hookIndex is required' })
    .int('hookIndex must be an integer')
    .min(0, 'hookIndex must not be negative'),
});

export const generateCommitMessageSchema = z.object({
  includeUnstaged: z.boolean().optional(),
});

/** One `pattern` or a list of `patterns` to append to .gitignore. */
export const gitignoreSchema = z
  .object({
    pattern: z.string().optional(),
    patterns: z.array(z.string()).optional(),
  })
  .transform(({ pattern, patterns }) => (patterns ?? (pattern ? [pattern] : [])).filter(Boolean))
  .refine((patterns) => patterns.length > 0, 'pattern or patterns is required');

export const createPRSchema = z.object({
  title: z.string().min(1, 'title is required').max(500),
  body: z.string().max(100_000),
});

const pullStrategySchema = z.enum(['ff-only', 'merge', 'rebase']);
export const pullSchema = z.object({
  strategy: pullStrategySchema.default('ff-only'),
});

export const createCommandSchema = z.object({
  label: z.string().min(1, 'label is required').max(200),
  command: z.string().min(1, 'command is required').max(10_000),
  port: z.number().int().optional(),
  portEnvVar: z.string().optional(),
});

export const hookTypeSchema = z.enum([
  'pre-commit',
  'commit-msg',
  'pre-push',
  'post-commit',
  'post-merge',
  'post-checkout',
]);

export const createHookSchema = z.object({
  hookType: hookTypeSchema.default('pre-commit'),
  label: z.string().min(1, 'label is required'),
  command: z.string().min(1, 'command is required'),
});

export const updateHookSchema = z.object({
  hookType: hookTypeSchema.optional(),
  label: z.string().min(1).optional(),
  command: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
});

/** `ProjectHook.review` of the file the user was shown. */
export const acceptHooksSchema = z.object({ review: z.string().min(1).max(200) });

export const reorderHooksSchema = z.object({
  hookType: hookTypeSchema,
  newOrder: z.array(z.number().int().min(0)),
});

export const createWorktreeSchema = z.object({
  projectId: z.string().min(1),
  branchName: z.string().min(1),
  baseBranch: branchNameSchema,
});

export const deleteWorktreeSchema = z.object({
  projectId: z.string().min(1),
  worktreePath: z.string().min(1),
  branchName: z.string().optional(),
  deleteBranch: z.boolean().default(false),
  // track-funny-actions: why the server asks (archive, delete, factory merge);
  // absent for the worktree settings screen.
  reason: z.enum(WORKSPACE_CLEANUP_REASONS).default('manual'),
  threadId: z.string().min(1).max(128).optional(),
});

/** A branch deleted on its own from the commit graph's menu (`DELETE`-like POST). */
export const deleteBranchSchema = z.object({
  projectId: z.string().min(1),
  branch: gitRefSchema,
  where: z.enum(['local', 'origin']),
  /** Local only: the unmerged commits the user agreed to lose. */
  confirmedUnmergedCommits: z.number().int().min(0).optional(),
});

export const addSkillSchema = z.object({
  identifier: z.string().min(1, 'identifier is required'),
});

export const addMcpServerSchema = z.object({
  name: z.string().min(1),
  provider: agentProviderSchema.optional(),
  type: z.enum(['stdio', 'http', 'sse']),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  scope: z.enum(['project', 'user']).optional(),
  projectPath: z.string().min(1),
  projectId: z.string().min(1).optional(),
});

export const mergeSchema = z.object({
  // gitRefSchema (not a bare string): targetBranch is passed positionally to
  // `git rebase`/`git checkout`/`git push origin <ref>`, so a value like
  // `--exec=<cmd>` would be a flag-injection → RCE vector. The leading-`-`
  // refusal + character whitelist close it (Security ME-3).
  targetBranch: gitRefSchema.optional(),
  push: z.boolean().default(false),
  cleanup: z.boolean().default(false),
});

const gitWorkflowActionSchema = z.enum([
  'commit',
  'amend',
  'commit-push',
  'commit-pr',
  'commit-merge',
  'push',
  'merge',
  'create-pr',
]);

export const workflowSchema = z.object({
  action: gitWorkflowActionSchema,
  message: z.string().max(50_000).optional(),
  filesToStage: z.array(z.string().max(1000)).max(1000).default([]),
  filesToUnstage: z.array(z.string().max(1000)).max(1000).default([]),
  amend: z.boolean().default(false),
  noVerify: z.boolean().default(false),
  prTitle: z.string().max(500).optional(),
  prBody: z.string().max(100_000).optional(),
  // gitRefSchema: same flag-injection concern as mergeSchema.targetBranch.
  targetBranch: gitRefSchema.optional(),
  cleanup: z.boolean().default(true),
});

// Security ME-4: leading-`-` rejection is the ACTUAL defense against
// `gh repo create <flag>` flag-injection — the character-class regex on
// its own still admits e.g. `--no-clobber` because `-` is a valid char in
// real repo/org names. Apply both to `name` and `org` for symmetry.
const ghRepoIdentSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid repository / org name')
  .refine((s) => !s.startsWith('-'), 'Name must not start with "-"');

export const publishRepoSchema = z.object({
  name: ghRepoIdentSchema,
  description: z.string().max(350).optional(),
  org: ghRepoIdentSchema.optional(),
  private: z.boolean().default(true),
});

export const setRemoteSchema = z.object({
  url: z
    .string()
    .min(1, 'url is required')
    .max(2048)
    .regex(
      /^(https?:\/\/|git:\/\/|ssh:\/\/|git@[^\s:]+:)/,
      'URL must start with https://, ssh://, git:// or use the git@host:path form',
    ),
});

// ── GitHub ──────────────────────────────────────────────────────

/** Allowed git hosting domains for clone operations. */
const ALLOWED_CLONE_HOSTS = new Set([
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'dev.azure.com',
  'ssh.dev.azure.com',
]);

export const cloneRepoSchema = z.object({
  cloneUrl: z
    .string()
    .url('Valid clone URL required')
    .refine(
      (url) => {
        try {
          const host = new URL(url).hostname;
          return ALLOWED_CLONE_HOSTS.has(host);
        } catch {
          return false;
        }
      },
      {
        message:
          'Clone URL must be from a supported git hosting provider (GitHub, GitLab, Bitbucket, Azure DevOps)',
      },
    ),
  destinationPath: z.string().min(1, 'Destination path is required'),
  name: z.string().optional(),
  /** Client-chosen id for the clone's `clone:progress` events. */
  cloneId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, 'cloneId must be 1-64 letters, digits, - or _')
    .optional(),
});

export const githubPollSchema = z.object({
  deviceCode: z.string().min(1, 'device_code is required'),
});

export const approveToolSchema = z.object({
  toolName: z.string().min(1, 'toolName is required'),
  approved: z.boolean(),
  allowedTools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
  scope: z.enum(['once', 'always']).optional(),
  pattern: z.string().optional(),
  toolInput: z.string().optional(),
});

export const respondPermissionRequestSchema = z.object({
  requestId: z.string().uuid('requestId must be a UUID'),
  decision: z.enum(['allow_once', 'allow_always', 'deny']),
});

// ── Regression proof schemas ────────────────────────────────────

export const startRegressionProofSchema = z.object({
  /** The commit to prove; the runner resolves the thread checkout's HEAD when absent. */
  headSha: gitRefSchema.optional(),
  /** The base branch; the runner resolves the repository's default branch when absent. */
  defaultBranch: z
    .string()
    .min(1)
    .max(255)
    .refine((s) => !s.startsWith('-'), 'branch must not start with "-"')
    .optional(),
  rules: z.array(
    z.object({
      globs: z.array(z.string()).min(1),
      command: z.string(),
      cwd: z.string().optional(),
    }),
  ),
  supportGlobs: z.array(z.string()).default([]),
  /** Run in each temporary worktree before the tests (e.g. a dependency install). */
  setupCommand: z.string().min(1).max(1000).optional(),
  timeoutMs: z.number().int().positive().default(600_000),
  /** Fetch `headSha` when the checkout does not have it (only for a sandbox thread). */
  fetchHead: z.boolean().default(false),
  /** `head-only`: the changed tests must pass on the head; the base is not checked out. */
  mode: z.enum(['regression', 'head-only']).default('regression'),
  /** How many times the changed tests must pass on the head. */
  headRuns: z.number().int().min(1).max(10).optional(),
});

/** A branch name a git command may take as an argument (never an option). */
const factoryBranchSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((s) => !s.startsWith('-'), 'branch must not start with "-"');

/** A step timeout: 10 minutes by default, at most an hour. */
/** A full or abbreviated commit id: never an option or a ref expression. */
const factoryCommitSchema = z.string().regex(/^[0-9a-f]{7,64}$/, 'Invalid commit id');
const factoryTimeoutSchema = z.number().int().positive().max(3_600_000).default(600_000);

/** A factory step the runner runs in the thread's checkout (openspec factory-integration). */
/**
 * The factory's cross-lane conflict check (openspec factory-lanes D7): the
 * lane branches to compare pairwise. Read-only on the runner.
 */
export const laneConflictsSchema = z.object({
  branches: z.array(factoryBranchSchema).min(2).max(20),
});

export const startFactoryStepSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command'),
    command: z.string().min(1).max(10_000),
    timeoutMs: factoryTimeoutSchema,
  }),
  z.object({
    kind: z.literal('integrate'),
    baseBranch: factoryBranchSchema,
    branch: factoryBranchSchema,
    regenerators: z
      .array(
        z.object({
          paths: z.array(z.string().min(1)).min(1),
          run: z.string().min(1).max(10_000),
          timeoutMs: factoryTimeoutSchema,
        }),
      )
      .max(50)
      .default([]),
    checks: z.array(z.string().min(1).max(10_000)).max(20).default([]),
    timeoutMs: factoryTimeoutSchema,
  }),
  // How the pull request's change differs at two commits (factory-approval-survives-integration).
  z.object({
    kind: z.literal('change-delta'),
    from: factoryCommitSchema,
    to: factoryCommitSchema,
    baseBranch: factoryBranchSchema,
    branch: factoryBranchSchema,
    timeoutMs: factoryTimeoutSchema,
  }),
]);

// ── Factory flow setup (openspec factory-flow-bootstrap) ────────

const setupCanarySchema = z.object({
  ruleIndex: z.number().int().min(0),
  passingPath: z.string().min(1).max(500),
  failingPath: z.string().min(1).max(500),
  passingContent: z.string().max(200_000).optional(),
  failingContent: z.string().max(200_000).optional(),
});

const setupProofRuleSchema = z.object({
  globs: z.array(z.string().min(1)).min(1),
  command: z.string().min(1).max(4000),
  cwd: z.string().min(1).max(500).optional(),
});

export const verifyFlowSetupSchema = z.object({
  baseSha: factoryCommitSchema,
  workflowYaml: z.string().min(1).max(500_000),
  rules: z.array(setupProofRuleSchema).min(1).max(50),
  setupCommand: z.string().min(1).max(4000).optional(),
  supportGlobs: z.array(z.string().min(1)).max(50).optional(),
  canaries: z.array(setupCanarySchema).min(1).max(50),
  infraFiles: z.array(z.string().min(1)).max(500).optional(),
  timeoutMs: z.number().int().positive().max(3_600_000).optional(),
});

export const commitFlowSetupSchema = z.object({
  /**
   * The default branch. Named `defaultBranch` until the commit was built from
   * the confirmed files: a runner from before that would publish the agent's
   * branch, and refuses this body instead.
   */
  targetBranch: factoryBranchSchema,
  /** The default branch's commit the setup started from. */
  baseSha: factoryCommitSchema,
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(500),
        content: z.string().max(500_000),
      }),
    )
    .min(1)
    .max(50),
  expectedFlowSha: z.string().regex(/^[0-9a-f]{64}$/, 'Invalid expectedFlowSha'),
  commitMessage: z.string().min(1).max(1000),
  remote: factoryBranchSchema.optional(),
});

/** The pull request carries the confirmed files too: its commit is built from them. */
export const openFlowSetupPRSchema = commitFlowSetupSchema.extend({
  setupBranch: factoryBranchSchema.optional(),
  title: z.string().min(1).max(300),
  body: z.string().max(65_000),
  githubToken: z.string().min(1).max(500).optional(),
});

// Answers of the setup routes, read by the server's runner client
// (`server/services/factory/flow-setup/factory-flow-setup-runner.ts`). The routes check
// what they send against these with `satisfies`.

export const flowSetupFileAnswerSchema = z.object({ path: z.string(), content: z.string() });

export const verifyFlowSetupStartAnswerSchema = z.object({
  jobId: z.string().min(1),
  state: z.enum(['running', 'done']),
});

export const setupCheckRunSchema = z.object({
  command: z.string(),
  files: z.array(z.string()),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  aborted: z.boolean(),
  outputTail: z.string(),
});

export const setupRuleVerdictSchema = z.object({
  ruleIndex: z.number().int().min(0),
  globs: z.array(z.string()),
  command: z.string(),
  cwd: z.string().optional(),
  accepted: z.boolean(),
  reason: z.string().optional(),
  passingRun: setupCheckRunSchema.optional(),
  failingRun: setupCheckRunSchema.optional(),
  existingRun: setupCheckRunSchema.optional(),
  twoFileRun: setupCheckRunSchema.optional(),
});

export const verifyFlowSetupResultSchema = z.object({
  ok: z.boolean(),
  failureReason: z
    .enum(['setup-failed', 'no-rules-survived', 'timed-out', 'aborted', 'worktree-failed'])
    .optional(),
  finding: z.string().optional(),
  setupOutputTail: z.string().optional(),
  verdicts: z.array(setupRuleVerdictSchema),
  prunedYaml: z.string().nullable(),
  acceptedCount: z.number().int().min(0),
  rejectedCount: z.number().int().min(0),
});

export const verifyFlowSetupPollAnswerSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('running') }),
  z.object({ state: z.literal('done'), result: verifyFlowSetupResultSchema }),
]);

export const commitFlowSetupAnswerSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), commitSha: z.string().min(1) }),
  z.object({
    ok: z.literal(false),
    kind: z.enum([
      'sha-mismatch',
      'invalid-path',
      'conflict',
      'branch-rule-rejected',
      'push-failed',
    ]),
    message: z.string(),
  }),
]);

export const openFlowSetupPRAnswerSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    prUrl: z.string().min(1),
    prNumber: z.number().int().nullable(),
  }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);

// ── Helper ───────────────────────────────────────────────────────

/** What a route hands to `validate`: a decoded JSON body, or a path / query value. */
export type RequestInput = JsonValue | undefined;

/** Validate request body; returns Result<T, DomainError> */
export function validate<T>(schema: z.ZodType<T>, data: RequestInput): Result<T, DomainError> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    return err(validationErr(firstIssue?.message ?? 'Invalid request body'));
  }
  return ok(result.data);
}

/**
 * A request's fields as the thread service takes them: its `allowedTools` /
 * `disallowedTools` are the trusted creator's lists (`toolOverride`), never
 * the ones a browser sent at the top level.
 */
export function withTrustedToolLists<
  T extends {
    allowedTools?: string[];
    disallowedTools?: string[];
    toolOverride?: { allowedTools?: string[]; disallowedTools?: string[] };
  },
>(body: T): Omit<T, 'toolOverride'> {
  const { toolOverride, ...rest } = body;
  return {
    ...rest,
    allowedTools: toolOverride?.allowedTools,
    disallowedTools: toolOverride?.disallowedTools,
  };
}
