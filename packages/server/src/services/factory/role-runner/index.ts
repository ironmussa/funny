/**
 * The public entry of the factory's `role-runner` module (openspec
 * factory-role-runner): runs a read-only role on a thread and answers its
 * validated result. The fake adapter is in `testing.ts`, for tests only.
 */
export { roleOfThreadTitle, roleThreadPrefix, roleThreadTitle } from './role-identity.js';
export type { RoleName, RoleSubject } from './role-identity.js';
export { REVIEWER_DISALLOWED_TOOLS, roleLaunchBody } from './role-launch.js';
export type { RoleRequest, RoleScope } from './role-launch.js';
export {
  lastJsonBlock,
  parseRoleResult,
  READ_ONLY_SHELL_RULE,
  readRoleResult,
  roleResultPorts,
} from './role-results.js';
export type { RoleFollowUpDeps, RoleResultError, RoleResultPorts } from './role-results.js';
export { createRoleRunner } from './role-runner.js';
export type {
  RoleAnswer,
  RoleCheckpoint,
  RolePoll,
  RoleRead,
  RoleRunner,
  RunRoleOptions,
} from './role-runner.js';
export type {
  RoleLaunchBody,
  RoleThreadEnd,
  RoleThreadMode,
  RoleThreads,
  RoleWaitAfter,
} from './role-threads.js';
