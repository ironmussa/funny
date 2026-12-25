/**
 * A project whose saved default is a provider funny removed: its new threads
 * take funny's default, since the saved one could only fail to start.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('a project default on a removed provider', () => {
  let t: TestApp;
  let repo: typeof import('../../services/project-repository.js');

  beforeAll(async () => {
    t = await createTestApp();
    repo = await import('../../services/project-repository.js');
  });

  beforeEach(() => {
    t.cleanup();
  });

  const insertProject = (row: { id: string } & Partial<typeof t.schema.projects.$inferInsert>) =>
    t.db
      .insert(t.schema.projects)
      .values({
        name: row.id,
        path: `/tmp/${row.id}`,
        userId: 'u1',
        createdAt: '2026-01-01T00:00:00.000Z',
        ...row,
      })
      .run();

  test('is read as not set, and its template is not shown', async () => {
    insertProject({
      id: 'p-old',
      defaultProvider: 'deepagent',
      defaultModel: 'minimax-m2.7',
      defaultAgentTemplateId: 'tpl-1',
    });
    const project = await repo.getProject('p-old');
    expect(project?.id).toBe('p-old');
    for (const field of ['defaultProvider', 'defaultModel', 'defaultAgentTemplateId']) {
      expect(project).not.toHaveProperty(field);
    }
  });

  test('a default on a provider funny has is kept', async () => {
    insertProject({
      id: 'p-new',
      defaultProvider: 'codex',
      defaultModel: 'gpt-5.5',
    });
    expect(await repo.getProject('p-new')).toMatchObject({
      defaultProvider: 'codex',
      defaultModel: 'gpt-5.5',
    });
  });
});
