/**
 * The result parser moved to the role runner (openspec factory-role-runner,
 * D4). Kept for the roles not yet moved onto it; removed in step 2.
 */
export {
  lastJsonBlock,
  parseRoleResult,
  READ_ONLY_SHELL_RULE,
  readRoleResult,
  roleResultPorts,
  type RoleFollowUpDeps,
  type RoleResultError,
  type RoleResultPorts,
} from '../role-runner/index.js';
