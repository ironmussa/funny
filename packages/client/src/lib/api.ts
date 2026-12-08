import { validateContainerUrl, type PullStrategy } from './api/_core';
import { agentExecutionProfilesApi } from './api/agent-execution-profiles';
import { agentTemplatesApi } from './api/agent-templates';
import { analyticsApi } from './api/analytics';
import { artifactsApi } from './api/artifacts';
import { automationsApi } from './api/automations';
import { browseApi } from './api/browse';
import { designsApi } from './api/designs';
import { extensionsApi } from './api/extensions';
import { gitApi } from './api/git';
import { githubApi } from './api/github';
import { githubAppApi } from './api/github-app';
import { infraApi } from './api/infra';
import { mcpApi } from './api/mcp';
import { personalTokensApi } from './api/personal-tokens';
import { pipelinesApi } from './api/pipelines';
import { profileApi } from './api/profile';
import { projectRunnersApi } from './api/project-runners';
import { projectsApi } from './api/projects';
import { skillsApi } from './api/skills';
import { systemApi } from './api/system';
import { teamApi } from './api/team';
import { testsApi } from './api/tests';
import { threadsApi } from './api/threads';
import { workflowsApi } from './api/workflows';
import { worktreesApi } from './api/worktrees';

// Re-export shared helpers/types consumed outside api.ts
export { validateContainerUrl };
export type { PullStrategy };

// Order preserves the original section layout in api.ts so method ordering
// (in the merged object) matches pre-split behavior exactly.
export const api = {
  ...projectsApi, // Projects + Startup Commands + Project Config + Weave + Hooks
  ...threadsApi, // Threads + queue + comments
  ...gitApi, // Git (thread + project scoped) and Git Workflow
  ...mcpApi, // MCP Servers
  ...worktreesApi, // Worktrees
  ...workflowsApi, // Versioned workflow YAML designer
  ...skillsApi, // Skills + Plugins
  ...automationsApi, // Automations
  ...pipelinesApi, // Pipelines
  ...agentExecutionProfilesApi, // Agent execution profiles
  ...projectRunnersApi, // Project ↔ runner binding (project-runner-binding)
  ...infraApi, // Sandbox provider connections + thread sandboxes (thread-sandboxes)
  ...agentTemplatesApi, // Agent Templates (per-user, Deep Agent only)
  ...browseApi, // Browse (filesystem)
  ...githubApi, // GitHub (status, OAuth, repos, issues, PRs, comments)
  ...githubAppApi, // The deployment's GitHub App for sandbox threads (admin)
  ...analyticsApi, // Analytics + Logs
  ...systemApi, // Setup + System + Files
  ...profileApi, // Profile
  ...artifactsApi, // Artifacts: forms answered through public links
  ...personalTokensApi, // Personal API tokens for the public REST API
  ...teamApi, // Team / Organization / Invites / Runners
  ...testsApi, // Test Runner
  ...designsApi, // Designs
  ...extensionsApi, // Extensions (visualizer plugins)
};
