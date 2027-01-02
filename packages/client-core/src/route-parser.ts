export interface ParsedClientRoute {
  orgSlug: string | null;
  settingsPage: string | null;
  preferencesPage: string | null;
  projectId: string | null;
  threadId: string | null;
  globalSearch: boolean;
  inbox: boolean;
  /** `/inbox/automations`: the inbox's automation list (set together with `inbox`). */
  inboxAutomations: boolean;
  analytics: boolean;
  /** The caller's artifacts (`/artifacts`). */
  artifacts: boolean;
  /** Full-screen Code Tours view (`/code-tours`). */
  codeTours: boolean;
  /** The workflows view: of `workflowsProjectId`, or asking which project (`/workflows`). */
  workflows: boolean;
  workflowsProjectId: string | null;
  /** The per-user proactive Pulse briefing view (`/pulse`). */
  pulse: boolean;
  liveColumns: boolean;
  addProject: boolean;
  designId: string | null;
  designsList: boolean;
  /** The factory view (`/factory`): the caller's factory runs across projects. */
  factory: boolean;
  /** The full-screen kanban board (`/kanban`). */
  kanban: boolean;
  scratchNew: boolean;
  externalClaudeSessionId: string | null;
}

const STATIC_ROUTES = new Set([
  'projects',
  'settings',
  'preferences',
  'inbox',
  'list',
  'kanban',
  'analytics',
  'artifacts',
  'code-tours',
  'factory',
  'workflows',
  'pulse',
  'grid',
  'threads',
  'new',
  'invite',
  'f',
  'scratch',
  'external',
]);

function stripOrgPrefix(pathname: string): [string | null, string] {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) return [null, '/'];
  const potentialSlug = segments[0] ?? '';
  if (STATIC_ROUTES.has(potentialSlug)) return [null, pathname];
  return [potentialSlug, `/${segments.slice(1).join('/')}`];
}

function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const patternSegments = pattern.split('/').filter(Boolean);
  const pathSegments = pathname.split('/').filter(Boolean);
  if (patternSegments.length !== pathSegments.length) return null;
  const parameters: Record<string, string> = {};
  for (let index = 0; index < patternSegments.length; index++) {
    const patternSegment = patternSegments[index] ?? '';
    const pathSegment = pathSegments[index] ?? '';
    if (patternSegment.startsWith(':')) parameters[patternSegment.slice(1)] = pathSegment;
    else if (patternSegment !== pathSegment) return null;
  }
  return parameters;
}

function blank(orgSlug: string | null): ParsedClientRoute {
  return {
    orgSlug,
    settingsPage: null,
    preferencesPage: null,
    projectId: null,
    threadId: null,
    globalSearch: false,
    inbox: false,
    inboxAutomations: false,
    analytics: false,
    artifacts: false,
    codeTours: false,
    workflows: false,
    workflowsProjectId: null,
    pulse: false,
    liveColumns: false,
    addProject: false,
    designId: null,
    designsList: false,
    factory: false,
    kanban: false,
    scratchNew: false,
    externalClaudeSessionId: null,
  };
}

/**
 * The views that show every project or one of them. The project goes in the
 * path, before the view: `/kanban` is every project's board, and
 * `/projects/<id>/kanban` that project's.
 */
const SCOPED_VIEWS: ReadonlyArray<readonly [string, Partial<ParsedClientRoute>]> = [
  ['/inbox', { inbox: true }],
  ['/inbox/automations', { inbox: true, inboxAutomations: true }],
  ['/list', { globalSearch: true }],
  ['/kanban', { kanban: true }],
  ['/analytics', { analytics: true }],
  ['/artifacts', { artifacts: true }],
  ['/code-tours', { codeTours: true }],
  ['/factory', { factory: true }],
];

function parseScopedView(path: string): Partial<ParsedClientRoute> | null {
  for (const [viewPath, flags] of SCOPED_VIEWS) {
    if (path === viewPath) return flags;
    const scoped = matchPath(`/projects/:projectId${viewPath}`, path);
    if (scoped) return { ...flags, projectId: scoped.projectId ?? null };
  }
  return null;
}

export function parseClientRoute(pathname: string): ParsedClientRoute {
  const [orgSlug, path] = stripOrgPrefix(pathname);
  const result = blank(orgSlug);
  const preferences = matchPath('/preferences/:pageId', path);
  if (preferences) return { ...result, preferencesPage: preferences.pageId ?? null };
  const legacyWorkflows = matchPath('/projects/:projectId/settings/workflows', path);
  if (legacyWorkflows) {
    return {
      ...result,
      projectId: legacyWorkflows.projectId ?? null,
      workflows: true,
      workflowsProjectId: legacyWorkflows.projectId ?? null,
    };
  }
  const projectSettings = matchPath('/projects/:projectId/settings/:pageId', path);
  if (projectSettings) {
    return {
      ...result,
      projectId: projectSettings.projectId ?? null,
      settingsPage: projectSettings.pageId ?? null,
    };
  }
  const settings = matchPath('/settings/:pageId', path);
  if (settings) return { ...result, settingsPage: settings.pageId ?? null };
  const design = matchPath('/projects/:projectId/designs/:designId', path);
  if (design) {
    return {
      ...result,
      projectId: design.projectId ?? null,
      designId: design.designId ?? null,
    };
  }
  const designs = matchPath('/projects/:projectId/designs', path);
  if (designs) {
    return { ...result, projectId: designs.projectId ?? null, designsList: true };
  }
  const workflows = matchPath('/projects/:projectId/workflows', path);
  if (workflows) {
    return {
      ...result,
      projectId: workflows.projectId ?? null,
      workflows: true,
      workflowsProjectId: workflows.projectId ?? null,
    };
  }
  const thread = matchPath('/projects/:projectId/threads/:threadId', path);
  if (thread) {
    return {
      ...result,
      projectId: thread.projectId ?? null,
      threadId: thread.threadId ?? null,
    };
  }
  const project = matchPath('/projects/:projectId', path);
  if (project) return { ...result, projectId: project.projectId ?? null };
  const scopedView = parseScopedView(path);
  if (scopedView) return { ...result, ...scopedView };
  // `/grid` is the old address of the threads grid, kept for saved links.
  if (path === '/threads' || path === '/grid') return { ...result, liveColumns: true };
  if (path === '/workflows') return { ...result, workflows: true };
  if (path === '/pulse') return { ...result, pulse: true };
  if (path === '/new') return { ...result, addProject: true };
  if (path === '/scratch/new') return { ...result, scratchNew: true };
  const externalSession = matchPath('/external/claude/:sessionId', path);
  if (externalSession) {
    return { ...result, externalClaudeSessionId: externalSession.sessionId ?? null };
  }
  const scratchThread = matchPath('/scratch/:threadId', path);
  if (scratchThread) return { ...result, threadId: scratchThread.threadId ?? null };
  return result;
}
