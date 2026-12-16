/**
 * The public entry of the factory's `github` module (openspec
 * factory-module-boundaries, factory-host-ports): GitHub's adapter of the
 * host's ports. Only `engine` imports it, to build the host.
 */
export { type WaitCiOptions, createFactoryCiActions } from './factory-ci-actions.js';
export { READY_ISSUES_PAGE, createFactoryGithub } from './factory-github.js';
