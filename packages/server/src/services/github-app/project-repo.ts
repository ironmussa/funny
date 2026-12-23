/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * The GitHub repository of a project as a user reaches it: the `origin` of
 * their checkout, read by their own runner, else the one their last sandbox of
 * the project cloned (the order a sandbox launch uses).
 */

import type { RunnerPorts } from '../runner-thread-launcher.js';
import { lastRepoUrlForProject } from '../thread-sandboxes/sandbox-launch.js';
import { createSandboxRunnerCalls } from '../thread-sandboxes/sandbox-runner-calls.js';
import { githubRepoOf } from './repo-url.js';

/** `owner/name`, or null when the project has no GitHub repository or it cannot be read. */
export type ProjectRepo = (userId: string, projectId: string) => Promise<string | null>;

export function createProjectRepo(ports: Partial<RunnerPorts>): ProjectRepo {
  const calls = createSandboxRunnerCalls(ports);
  return async (userId, projectId) => {
    const remote = await calls.projectRemoteUrl({ userId, projectId });
    const url = remote.isOk() ? remote.value : null;
    return githubRepoOf(url ?? (await lastRepoUrlForProject(userId, projectId)));
  };
}
