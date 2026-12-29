import { describe, expect, test } from 'bun:test';

import { parseClientRoute } from '../route-parser';

describe('renderer-neutral route parser', () => {
  test('parses project, scratch, and organization-prefixed threads', () => {
    expect(parseClientRoute('/projects/p1/threads/t1')).toMatchObject({
      orgSlug: null,
      projectId: 'p1',
      threadId: 't1',
    });
    expect(parseClientRoute('/scratch/t2')).toMatchObject({ projectId: null, threadId: 't2' });
    expect(parseClientRoute('/acme/projects/p1/threads/t3')).toMatchObject({
      orgSlug: 'acme',
      projectId: 'p1',
      threadId: 't3',
    });
  });

  test('preserves workflow, settings, and full-screen route precedence', () => {
    expect(parseClientRoute('/projects/p1/settings/workflows')).toMatchObject({
      projectId: 'p1',
      workflows: true,
      workflowsProjectId: 'p1',
      settingsPage: null,
    });
    // The view of no project yet: it asks for one.
    expect(parseClientRoute('/acme/workflows')).toMatchObject({
      orgSlug: 'acme',
      workflows: true,
      workflowsProjectId: null,
      projectId: null,
    });
    expect(parseClientRoute('/workflows')).toMatchObject({ orgSlug: null, workflows: true });
    expect(parseClientRoute('/projects/p1/settings/git')).toMatchObject({
      projectId: 'p1',
      settingsPage: 'git',
    });
    expect(parseClientRoute('/threads').liveColumns).toBe(true);
    // The old address still opens it.
    expect(parseClientRoute('/grid').liveColumns).toBe(true);
    expect(parseClientRoute('/inbox')).toMatchObject({ inbox: true, inboxAutomations: false });
    expect(parseClientRoute('/inbox/automations')).toMatchObject({
      inbox: true,
      inboxAutomations: true,
    });
    expect(parseClientRoute('/acme/inbox/automations')).toMatchObject({
      orgSlug: 'acme',
      inboxAutomations: true,
    });
    expect(parseClientRoute('/factory')).toMatchObject({ factory: true, orgSlug: null });
    expect(parseClientRoute('/acme/factory')).toMatchObject({ factory: true, orgSlug: 'acme' });
    expect(parseClientRoute('/kanban')).toMatchObject({ kanban: true, globalSearch: false });
  });

  test('parses the views scoped to one project, with the project first', () => {
    expect(parseClientRoute('/projects/p1/kanban')).toMatchObject({
      projectId: 'p1',
      kanban: true,
      threadId: null,
    });
    expect(parseClientRoute('/acme/projects/p1/factory')).toMatchObject({
      orgSlug: 'acme',
      projectId: 'p1',
      factory: true,
    });
    expect(parseClientRoute('/projects/p1/inbox')).toMatchObject({
      projectId: 'p1',
      inbox: true,
      inboxAutomations: false,
    });
    expect(parseClientRoute('/projects/p1/inbox/automations')).toMatchObject({
      projectId: 'p1',
      inbox: true,
      inboxAutomations: true,
    });
    expect(parseClientRoute('/projects/p1/list')).toMatchObject({
      projectId: 'p1',
      globalSearch: true,
    });
    expect(parseClientRoute('/projects/p1/analytics')).toMatchObject({
      projectId: 'p1',
      analytics: true,
    });
    expect(parseClientRoute('/artifacts')).toMatchObject({ artifacts: true, projectId: null });
    // `/f/<token>` is a form link, never an organization's slug.
    expect(parseClientRoute('/f/abc').orgSlug).toBeNull();
  });
});
