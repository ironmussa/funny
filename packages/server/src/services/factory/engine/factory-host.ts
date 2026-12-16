/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: factory
 * @domain layer: application
 *
 * The one place that picks the adapter of the factory's host (openspec
 * factory-host-ports, D7): the issue tracker and the code host the engine
 * hands to its steps. GitHub's adapter serves both today. Another host is a
 * new adapter module and a branch here.
 */

import type { RunnerPorts } from '../../runner-thread-launcher.js';
import { createFactoryGithub } from '../github/index.js';
import type { FactoryHost } from '../host/index.js';

export interface FactoryHostDeps {
  ports: RunnerPorts;
  /** The factory's "merge into" branch setting for an enabler's project, or null. */
  baseBranchOf: (ownerId: string, projectId: string) => Promise<string | null>;
  /** The `fetch` the adapter calls its host with (the server's instrumented one). */
  fetch?: typeof fetch;
}

/** The host's two ports for this server's factories. */
export function resolveFactoryHost(deps: FactoryHostDeps): FactoryHost {
  return createFactoryGithub(deps.ports, deps.baseBranchOf, deps.fetch);
}
