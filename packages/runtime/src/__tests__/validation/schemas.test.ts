import { describe, test, expect } from 'bun:test';

import {
  createProjectSchema,
  createThreadSchema,
  createIdleThreadSchema,
  convertToWorktreeSchema,
  createWorktreeSchema,
  updateProjectSchema,
  sendMessageSchema,
  threadModeSchema,
  permissionModeSchema,
  stageFilesSchema,
  commitSchema,
  createPRSchema,
  mergeSchema,
  workflowSchema,
  threadStageSchema,
  validate,
  type RequestInput,
  gitRefSchema,
  checkoutHashSchema,
  publishRepoSchema,
  stashSchema,
  runHookCommandSchema,
  gitignoreSchema,
  generateCommitMessageSchema,
  hookTypeSchema,
} from '../../validation/schemas.js';

// ── Enum schemas ─────────────────────────────────────────────

describe('threadModeSchema', () => {
  test('accepts "local"', () => {
    expect(threadModeSchema.safeParse('local').success).toBe(true);
  });

  test('accepts "worktree"', () => {
    expect(threadModeSchema.safeParse('worktree').success).toBe(true);
  });

  test('rejects invalid value', () => {
    expect(threadModeSchema.safeParse('invalid').success).toBe(false);
  });

  test('rejects empty string', () => {
    expect(threadModeSchema.safeParse('').success).toBe(false);
  });

  test('rejects number', () => {
    expect(threadModeSchema.safeParse(123).success).toBe(false);
  });
});

describe('permissionModeSchema', () => {
  test('accepts "plan"', () => {
    expect(permissionModeSchema.safeParse('plan').success).toBe(true);
  });

  test('accepts "auto"', () => {
    expect(permissionModeSchema.safeParse('auto').success).toBe(true);
  });

  test('accepts "autoEdit"', () => {
    expect(permissionModeSchema.safeParse('autoEdit').success).toBe(true);
  });

  test('accepts "confirmEdit"', () => {
    expect(permissionModeSchema.safeParse('confirmEdit').success).toBe(true);
  });

  test('rejects invalid value', () => {
    expect(permissionModeSchema.safeParse('readOnly').success).toBe(false);
  });
});

describe('threadStageSchema', () => {
  test('accepts "backlog"', () => {
    expect(threadStageSchema.safeParse('backlog').success).toBe(true);
  });

  test('accepts "in_progress"', () => {
    expect(threadStageSchema.safeParse('in_progress').success).toBe(true);
  });

  test('accepts "review"', () => {
    expect(threadStageSchema.safeParse('review').success).toBe(true);
  });

  test('accepts "done"', () => {
    expect(threadStageSchema.safeParse('done').success).toBe(true);
  });

  test('accepts "archived"', () => {
    expect(threadStageSchema.safeParse('archived').success).toBe(true);
  });

  test('rejects "cancelled"', () => {
    expect(threadStageSchema.safeParse('cancelled').success).toBe(false);
  });
});

// ── createProjectSchema ──────────────────────────────────────

describe('createProjectSchema', () => {
  test('accepts valid project', () => {
    const result = createProjectSchema.safeParse({
      name: 'My Project',
      path: '/home/user/project',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe('My Project');
      expect(result.data.path).toBe('/home/user/project');
    }
  });

  test('rejects missing name', () => {
    const result = createProjectSchema.safeParse({ path: '/some/path' });
    expect(result.success).toBe(false);
  });

  test('rejects empty name', () => {
    const result = createProjectSchema.safeParse({ name: '', path: '/some/path' });
    expect(result.success).toBe(false);
  });

  test('rejects missing path', () => {
    const result = createProjectSchema.safeParse({ name: 'Project' });
    expect(result.success).toBe(false);
  });

  test('rejects empty path', () => {
    const result = createProjectSchema.safeParse({ name: 'Project', path: '' });
    expect(result.success).toBe(false);
  });

  test('rejects empty object', () => {
    const result = createProjectSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  test('strips extra fields', () => {
    const result = createProjectSchema.safeParse({
      name: 'Test',
      path: '/path',
      extra: 'should be stripped',
    });
    expect(result.success).toBe(true);
  });
});

// ── createThreadSchema ───────────────────────────────────────

describe('createThreadSchema', () => {
  const validThread = {
    projectId: 'proj-1',
    mode: 'local' as const,
    prompt: 'Do something',
  };

  test('accepts minimal valid thread', () => {
    const result = createThreadSchema.safeParse(validThread);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.projectId).toBe('proj-1');
      expect(result.data.mode).toBe('local');
      expect(result.data.prompt).toBe('Do something');
    }
  });

  test('accepts source "agent-spawn" for cross-project funny_spawn_thread', () => {
    const result = createThreadSchema.safeParse({
      ...validThread,
      source: 'agent-spawn',
      parentThreadId: 'parent-1',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.source).toBe('agent-spawn');
      expect(result.data.parentThreadId).toBe('parent-1');
    }
  });

  test('accepts a client-chosen id and leaves it absent when not sent', () => {
    const withId = createThreadSchema.safeParse({ ...validThread, id: 'V1StGXR8_Z5jdHi6B-myT' });
    expect(withId.success && withId.data.id).toBe('V1StGXR8_Z5jdHi6B-myT');
    const without = createThreadSchema.safeParse(validThread);
    expect(without.success && without.data.id).toBeUndefined();
  });

  test.each(['../etc', 'V1StGXR8_Z5jdHi6B-my', 'V1StGXR8_Z5jdHi6B-myTx'])(
    'rejects the malformed id %p',
    (id) => {
      expect(createThreadSchema.safeParse({ ...validThread, id }).success).toBe(false);
      expect(
        createIdleThreadSchema.safeParse({ projectId: 'p1', title: 't', mode: 'local', id })
          .success,
      ).toBe(false);
    },
  );

  test('the idle schema accepts a client-chosen id', () => {
    const r = createIdleThreadSchema.safeParse({
      projectId: 'p1',
      title: 't',
      mode: 'local',
      id: 'V1StGXR8_Z5jdHi6B-myT',
    });
    expect(r.success && r.data.id).toBe('V1StGXR8_Z5jdHi6B-myT');
  });

  test('accepts the issue factory as a thread source', () => {
    // The server's factory watcher starts threads with source 'factory'; a
    // runner that refused it would fail every factory run with a 400.
    const result = createThreadSchema.safeParse({ ...validThread, source: 'factory' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.source).toBe('factory');
  });

  test('leaves provider, model and permissionMode unset when absent', () => {
    // The service resolves them from the project's defaults first
    // (`resolveRunDefaults`). A schema default here hid the project's choice:
    // factory threads, which send no model, ran on DEFAULT_MODEL instead of the
    // project's default model.
    const result = createThreadSchema.safeParse(validThread);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.provider).toBeUndefined();
      expect(result.data.model).toBeUndefined();
      expect(result.data.permissionMode).toBeUndefined();
    }
  });

  test('rejects an empty prompt without attachments', () => {
    const result = createThreadSchema.safeParse({ ...validThread, prompt: '' });
    expect(result.success).toBe(false);
  });

  test('accepts an empty prompt when the thread starts with images', () => {
    const result = createThreadSchema.safeParse({
      ...validThread,
      prompt: '',
      images: [
        {
          type: 'image' as const,
          source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'b' },
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  test('applies default title to empty string', () => {
    const result = createThreadSchema.safeParse(validThread);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.title).toBe('');
    }
  });

  test('accepts all valid fields', () => {
    const result = createThreadSchema.safeParse({
      ...validThread,
      title: 'My thread',
      model: 'opus',
      permissionMode: 'plan',
      baseBranch: 'main',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.model).toBe('opus');
      expect(result.data.permissionMode).toBe('plan');
      expect(result.data.baseBranch).toBe('main');
      expect(result.data.title).toBe('My thread');
    }
  });

  test('rejects missing projectId', () => {
    const result = createThreadSchema.safeParse({ mode: 'local', prompt: 'test' });
    expect(result.success).toBe(false);
  });

  test('rejects missing mode', () => {
    const result = createThreadSchema.safeParse({ projectId: 'p1', prompt: 'test' });
    expect(result.success).toBe(false);
  });

  test('rejects missing prompt', () => {
    const result = createThreadSchema.safeParse({ projectId: 'p1', mode: 'local' });
    expect(result.success).toBe(false);
  });

  test('rejects empty prompt', () => {
    const result = createThreadSchema.safeParse({ ...validThread, prompt: '' });
    expect(result.success).toBe(false);
  });

  test('rejects invalid mode', () => {
    const result = createThreadSchema.safeParse({ ...validThread, mode: 'remote' });
    expect(result.success).toBe(false);
  });

  test('rejects invalid model', () => {
    const result = createThreadSchema.safeParse({ ...validThread, model: 'gpt-4' });
    expect(result.success).toBe(false);
  });

  test('accepts haiku model', () => {
    const result = createThreadSchema.safeParse({ ...validThread, model: 'haiku' });
    expect(result.success).toBe(true);
  });

  test('accepts dynamic Pi model id (provider=pi)', () => {
    const result = createThreadSchema.safeParse({
      ...validThread,
      provider: 'pi',
      model: 'zai/glm-5.1',
    });
    expect(result.success).toBe(true);
  });

  test('rejects Pi model id when provider is not pi', () => {
    const result = createThreadSchema.safeParse({
      ...validThread,
      provider: 'claude',
      model: 'zai/glm-5.1',
    });
    expect(result.success).toBe(false);
  });

  test('accepts worktree mode', () => {
    const result = createThreadSchema.safeParse({ ...validThread, mode: 'worktree' });
    expect(result.success).toBe(true);
  });

  test('accepts fileReferences array', () => {
    const result = createThreadSchema.safeParse({
      ...validThread,
      fileReferences: [{ path: 'src/index.ts' }, { path: 'README.md' }],
    });
    expect(result.success).toBe(true);
  });

  test('rejects fileReferences exceeding max (20)', () => {
    const refs = Array.from({ length: 21 }, (_, i) => ({ path: `file${i}.ts` }));
    const result = createThreadSchema.safeParse({
      ...validThread,
      fileReferences: refs,
    });
    expect(result.success).toBe(false);
  });
});

// ── updateProjectSchema ──────────────────────────────────────

describe('updateProjectSchema', () => {
  test('accepts valid name', () => {
    const result = updateProjectSchema.safeParse({ name: 'New Name' });
    expect(result.success).toBe(true);
  });

  test('accepts valid hex color', () => {
    const result = updateProjectSchema.safeParse({ color: '#FF5733' });
    expect(result.success).toBe(true);
  });

  test('accepts lowercase hex color', () => {
    const result = updateProjectSchema.safeParse({ color: '#ff5733' });
    expect(result.success).toBe(true);
  });

  test('accepts null color (to clear)', () => {
    const result = updateProjectSchema.safeParse({ color: null });
    expect(result.success).toBe(true);
  });

  test('rejects invalid hex color (missing #)', () => {
    const result = updateProjectSchema.safeParse({ color: 'FF5733' });
    expect(result.success).toBe(false);
  });

  test('rejects invalid hex color (too short)', () => {
    const result = updateProjectSchema.safeParse({ color: '#FFF' });
    expect(result.success).toBe(false);
  });

  test('rejects invalid hex color (too long)', () => {
    const result = updateProjectSchema.safeParse({ color: '#FF5733AA' });
    expect(result.success).toBe(false);
  });

  test('rejects invalid hex characters', () => {
    const result = updateProjectSchema.safeParse({ color: '#GGGGGG' });
    expect(result.success).toBe(false);
  });

  test('rejects empty name', () => {
    const result = updateProjectSchema.safeParse({ name: '' });
    expect(result.success).toBe(false);
  });

  test('accepts empty object (all fields optional)', () => {
    const result = updateProjectSchema.safeParse({});
    expect(result.success).toBe(true);
  });
});

// ── sendMessageSchema ────────────────────────────────────────

describe('sendMessageSchema', () => {
  test('accepts valid message', () => {
    const result = sendMessageSchema.safeParse({ content: 'Hello' });
    expect(result.success).toBe(true);
  });

  test('rejects empty content', () => {
    const result = sendMessageSchema.safeParse({ content: '' });
    expect(result.success).toBe(false);
  });

  test('rejects missing content', () => {
    const result = sendMessageSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  test('accepts empty content when the message carries images', () => {
    const result = sendMessageSchema.safeParse({
      content: '',
      images: [
        {
          type: 'image' as const,
          source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'b' },
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  test('accepts with optional model', () => {
    const result = sendMessageSchema.safeParse({ content: 'test', model: 'opus' });
    expect(result.success).toBe(true);
  });

  test('accepts with optional permissionMode', () => {
    const result = sendMessageSchema.safeParse({ content: 'test', permissionMode: 'plan' });
    expect(result.success).toBe(true);
  });

  test('accepts with optional images array', () => {
    const result = sendMessageSchema.safeParse({
      content: 'test',
      images: [
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: 'base64data',
          },
        },
      ],
    });
    expect(result.success).toBe(true);
  });
});

// ── baseBranch flag injection (security M7) ─────────────────

describe('baseBranch fields reject git option injection', () => {
  const schemas = [
    ['createThreadSchema', createThreadSchema, { projectId: 'p1', mode: 'local', prompt: 'x' }],
    [
      'createIdleThreadSchema',
      createIdleThreadSchema,
      { projectId: 'p1', title: 't', mode: 'local' },
    ],
    ['sendMessageSchema', sendMessageSchema, { content: 'x' }],
    ['convertToWorktreeSchema', convertToWorktreeSchema, {}],
    ['createWorktreeSchema', createWorktreeSchema, { projectId: 'p1', branchName: 'b' }],
  ] as const;

  for (const [name, schema, base] of schemas) {
    test(`${name} rejects "--output=x"`, () => {
      expect(schema.safeParse({ ...base, baseBranch: '--output=x' }).success).toBe(false);
      expect(schema.safeParse({ ...base, baseBranch: 'main\n--x' }).success).toBe(false);
    });

    test(`${name} accepts a normal branch`, () => {
      expect(schema.safeParse({ ...base, baseBranch: 'origin/feature-1' }).success).toBe(true);
    });
  }
});

// ── stageFilesSchema ─────────────────────────────────────────

describe('stageFilesSchema', () => {
  test('accepts array with paths', () => {
    const result = stageFilesSchema.safeParse({ paths: ['src/index.ts'] });
    expect(result.success).toBe(true);
  });

  test('accepts multiple paths', () => {
    const result = stageFilesSchema.safeParse({ paths: ['a.ts', 'b.ts', 'c.ts'] });
    expect(result.success).toBe(true);
  });

  test('rejects empty paths array', () => {
    const result = stageFilesSchema.safeParse({ paths: [] });
    expect(result.success).toBe(false);
  });

  test('rejects missing paths', () => {
    const result = stageFilesSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

// ── commitSchema ─────────────────────────────────────────────

describe('commitSchema', () => {
  test('accepts valid message', () => {
    const result = commitSchema.safeParse({ message: 'fix: resolve crash' });
    expect(result.success).toBe(true);
  });

  test('rejects empty message', () => {
    const result = commitSchema.safeParse({ message: '' });
    expect(result.success).toBe(false);
  });

  test('rejects missing message', () => {
    const result = commitSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

// ── createPRSchema ───────────────────────────────────────────

describe('createPRSchema', () => {
  test('accepts valid PR', () => {
    const result = createPRSchema.safeParse({ title: 'Add feature', body: 'Description here' });
    expect(result.success).toBe(true);
  });

  test('rejects empty title', () => {
    const result = createPRSchema.safeParse({ title: '', body: 'desc' });
    expect(result.success).toBe(false);
  });

  test('accepts empty body', () => {
    const result = createPRSchema.safeParse({ title: 'Title', body: '' });
    expect(result.success).toBe(true);
  });

  test('rejects missing body', () => {
    const result = createPRSchema.safeParse({ title: 'Title' });
    expect(result.success).toBe(false);
  });
});

// ── mergeSchema ──────────────────────────────────────────────

describe('mergeSchema', () => {
  test('accepts empty object (all optional)', () => {
    const result = mergeSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.push).toBe(false);
      expect(result.data.cleanup).toBe(false);
    }
  });

  test('accepts targetBranch', () => {
    const result = mergeSchema.safeParse({ targetBranch: 'main' });
    expect(result.success).toBe(true);
  });

  test('accepts push=true', () => {
    const result = mergeSchema.safeParse({ push: true });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.push).toBe(true);
    }
  });

  test('accepts cleanup=true', () => {
    const result = mergeSchema.safeParse({ cleanup: true });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.cleanup).toBe(true);
    }
  });

  // Regression (Security): targetBranch is passed positionally to `git rebase`/
  // `git checkout`/`git push origin <ref>`, so a leading-dash value would be a
  // flag-injection → RCE vector (e.g. `git rebase --exec=<cmd>`). It must use
  // the git-ref grammar, not a bare string.
  test('rejects flag-injection targetBranch', () => {
    for (const candidate of ['--exec=touch /tmp/pwned', '-rf', '--upload-pack=evil']) {
      expect(mergeSchema.safeParse({ targetBranch: candidate }).success).toBe(false);
    }
  });
});

// ── workflowSchema ───────────────────────────────────────────

describe('workflowSchema', () => {
  test('accepts a valid targetBranch', () => {
    const result = workflowSchema.safeParse({ action: 'merge', targetBranch: 'main' });
    expect(result.success).toBe(true);
  });

  // Same flag-injection concern as mergeSchema.targetBranch.
  test('rejects flag-injection targetBranch', () => {
    for (const candidate of ['--exec=touch /tmp/pwned', '-rf']) {
      expect(workflowSchema.safeParse({ action: 'merge', targetBranch: candidate }).success).toBe(
        false,
      );
    }
  });
});

// ── validate() helper ────────────────────────────────────────

describe('validate', () => {
  test('returns ok for valid data', () => {
    const result = validate(createProjectSchema, { name: 'Test', path: '/path' });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual({ name: 'Test', path: '/path' });
    }
  });

  test('returns err for invalid data', () => {
    const result = validate(createProjectSchema, { name: '' });
    expect(result.isErr()).toBe(true);
  });

  test('err contains VALIDATION type', () => {
    const result = validate(createProjectSchema, {});
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.type).toBe('VALIDATION');
    }
  });

  test('err contains first issue message', () => {
    const result = validate(commitSchema, { message: '' });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.message).toBe('message is required');
    }
  });

  test('returns ok with defaults applied', () => {
    const result = validate(createThreadSchema, {
      projectId: 'p1',
      mode: 'local',
      prompt: 'test',
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.source).toBe('web');
      // Run settings stay unset: the service takes them from the project.
      expect(result.value.model).toBeUndefined();
    }
  });

  test('returns err for completely wrong type', () => {
    const result = validate(createProjectSchema, 'not an object');
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.type).toBe('VALIDATION');
    }
  });

  test('returns err for null input', () => {
    const result = validate(createProjectSchema, null);
    expect(result.isErr()).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// Security regression tests
// ─────────────────────────────────────────────────────────────

/**
 * ME-3 — git ref / hash argument schema. Without this guard, a body like
 * `{ hash: "--force" }` would reach `git checkout --force` as a flag.
 */
describe('gitRefSchema (security ME-3)', () => {
  test('accepts a normal commit hash', () => {
    expect(gitRefSchema.safeParse('a1b2c3d4').success).toBe(true);
  });

  test('accepts ref shorthands (HEAD^, origin/main, branch@{1})', () => {
    expect(gitRefSchema.safeParse('HEAD^').success).toBe(true);
    expect(gitRefSchema.safeParse('origin/main').success).toBe(true);
    expect(gitRefSchema.safeParse('feature/x').success).toBe(true);
    expect(gitRefSchema.safeParse('branch@{1}').success).toBe(true);
  });

  test('rejects leading-dash (flag injection)', () => {
    for (const candidate of ['-rf', '--exec=evil', '--no-verify', '-d']) {
      expect(gitRefSchema.safeParse(candidate).success).toBe(false);
    }
  });

  test('rejects shell metacharacters', () => {
    for (const candidate of ['$(rm -rf /)', '`whoami`', 'a;ls', 'a|cat', 'a && b', 'a\nb', 'a b']) {
      expect(gitRefSchema.safeParse(candidate).success).toBe(false);
    }
  });

  test('rejects empty string and oversize', () => {
    expect(gitRefSchema.safeParse('').success).toBe(false);
    expect(gitRefSchema.safeParse('a'.repeat(256)).success).toBe(false);
  });

  test('checkoutHashSchema rejects leading-dash via the wrapping schema', () => {
    const result = validate(checkoutHashSchema, { hash: '--force' });
    expect(result.isErr()).toBe(true);
  });

  test('checkoutHashSchema accepts a real-looking hash', () => {
    const result = validate(checkoutHashSchema, { hash: 'a1b2c3d4e5f6' });
    expect(result.isOk()).toBe(true);
  });
});

/**
 * ME-4 — publishRepoSchema.org regex. Without it, `org: "--no-clobber"`
 * would reach `gh repo create <flag>` as an argv flag.
 */
describe('publishRepoSchema.org (security ME-4)', () => {
  test('accepts a normal org name', () => {
    const result = publishRepoSchema.safeParse({
      name: 'my-repo',
      org: 'my-org',
    });
    expect(result.success).toBe(true);
  });

  test('rejects leading-dash org', () => {
    const result = publishRepoSchema.safeParse({
      name: 'my-repo',
      org: '--no-clobber',
    });
    expect(result.success).toBe(false);
  });

  test('rejects shell metacharacters in org', () => {
    const result = publishRepoSchema.safeParse({
      name: 'my-repo',
      org: 'evil$(whoami)',
    });
    expect(result.success).toBe(false);
  });

  test('org is optional — schema passes without it', () => {
    const result = publishRepoSchema.safeParse({ name: 'my-repo' });
    expect(result.success).toBe(true);
  });
});

// ── Git request bodies that used to be read without a schema ──

/** The parsed value `validate` returns for `data` (the test fails if it refuses it). */
function parsedValue(schema: Parameters<typeof validate>[0], data: RequestInput): unknown {
  return validate(schema, data).match(
    (value) => value,
    (error) => {
      throw new Error(`expected ${JSON.stringify(data)} to validate: ${error.message}`);
    },
  );
}

/** The first error message `validate` would return for `data`. */
function errorOf(schema: Parameters<typeof validate>[0], data: RequestInput): string | undefined {
  const result = validate(schema, data);
  return result.isErr() ? result.error.message : undefined;
}

describe('stashSchema', () => {
  test('an absent or empty file list stashes everything', () => {
    expect(parsedValue(stashSchema, {})).toEqual({});
    expect(parsedValue(stashSchema, { files: [] })).toEqual({ files: [] });
  });

  test('refuses non-string and empty paths instead of passing them to git', () => {
    expect(validate(stashSchema, { files: ['a.ts', 42] }).isErr()).toBe(true);
    expect(errorOf(stashSchema, { files: [''] })).toBe('files must not contain empty paths');
  });
});

describe('runHookCommandSchema', () => {
  test('accepts a non-negative integer index', () => {
    expect(parsedValue(runHookCommandSchema, { hookIndex: 0 })).toEqual({
      hookIndex: 0,
    });
  });

  test('refuses a missing, fractional or negative index with a 400 message', () => {
    expect(errorOf(runHookCommandSchema, {})).toBe('hookIndex is required');
    // Before, 1.5 passed `typeof === 'number'` and `hooks[1.5]` crashed with a 500.
    expect(errorOf(runHookCommandSchema, { hookIndex: 1.5 })).toBe('hookIndex must be an integer');
    expect(errorOf(runHookCommandSchema, { hookIndex: -1 })).toBe('hookIndex must not be negative');
  });
});

describe('gitignoreSchema', () => {
  test('takes one pattern or a list, dropping empty entries', () => {
    expect(parsedValue(gitignoreSchema, { pattern: 'dist/' })).toEqual(['dist/']);
    expect(parsedValue(gitignoreSchema, { patterns: ['a', '', 'b'] })).toEqual(['a', 'b']);
  });

  test('refuses a body with no usable pattern', () => {
    expect(errorOf(gitignoreSchema, {})).toBe('pattern or patterns is required');
    expect(errorOf(gitignoreSchema, { patterns: [''] })).toBe('pattern or patterns is required');
    expect(validate(gitignoreSchema, { patterns: [1] }).isErr()).toBe(true);
  });
});

describe('generateCommitMessageSchema', () => {
  test('includeUnstaged is an optional boolean', () => {
    expect(parsedValue(generateCommitMessageSchema, {})).toEqual({});
    expect(validate(generateCommitMessageSchema, { includeUnstaged: 'yes' }).isErr()).toBe(true);
  });
});

describe('hookTypeSchema', () => {
  test('accepts the known hook types only', () => {
    expect(hookTypeSchema.safeParse('pre-push').success).toBe(true);
    expect(hookTypeSchema.safeParse('../../etc').success).toBe(false);
  });
});
