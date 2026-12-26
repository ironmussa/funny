/**
 * The public entry of the factory's `role-runner` module (openspec
 * factory-role-runner): runs a read-only role on a thread and answers its
 * validated result. The fake adapter is in `testing.ts`, for tests only.
 */
export { roleOfThreadTitle, roleThreadPrefix, roleThreadTitle } from './role-identity.js';
export type { RoleSubject } from './role-identity.js';
export { REVIEWER_DISALLOWED_TOOLS, roleLaunchBody } from './role-launch.js';
export type { RoleAgent, RoleRequest } from './role-launch.js';
export { parseRoleResult, READ_ONLY_SHELL_RULE, reemitPrompt } from './role-results.js';
export { createRoleRunner } from './role-runner.js';
export type {
  RoleAnswer,
  RoleCheckpoint,
  RolePoll,
  RoleRead,
  RoleRunner,
  RunRoleOptions,
} from './role-runner.js';
export type { RoleLaunchBody, RoleThreads } from './role-threads.js';
