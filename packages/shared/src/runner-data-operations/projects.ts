import { z } from 'zod';

import { defineDataOperation, returns, type DataRefusal, type Row } from './define.js';
import { id, optionalText, principal, text } from './fields.js';
import { readPrincipal, readProjectId, sendInputProjectId, sendNothing } from './wire.js';

export const PROJECT_OPERATIONS = [
  defineDataOperation({
    name: 'data:get_project',
    kind: 'getProject',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ projectId: text }),
    output: returns<{ type: 'data:get_project_response'; project: Row | null }>(),
    toWire: sendInputProjectId,
    fromWire: readProjectId,
  }),
  defineDataOperation({
    name: 'data:get_startup_command',
    kind: 'getStartupCommand',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ cmdId: text, projectId: text }),
    output: returns<{ type: 'data:get_startup_command_response'; command: Row | null }>(),
    toWire: (input) => ({ commandId: input.cmdId, projectId: input.projectId }),
    fromWire: (value) => ({ cmdId: value.commandId, projectId: value.projectId }),
  }),
  defineDataOperation({
    name: 'data:get_agent_template',
    kind: 'getAgentTemplate',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ templateId: text }),
    output: returns<{ type: 'data:get_agent_template_response'; template: Row | null }>(),
    toWire: (input) => ({ templateId: input.templateId }),
    fromWire: (value) => ({ templateId: value.templateId }),
  }),
  defineDataOperation({
    name: 'data:list_projects',
    kind: 'listProjects',
    scope: 'list',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ userId: principal }),
    output: returns<{ type: 'data:list_projects_response'; projects: Row[] }>(),
    toWire: sendNothing,
    fromWire: readPrincipal,
  }),
  defineDataOperation({
    name: 'data:list_project_threads',
    kind: 'listProjectThreads',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ projectId: text }),
    output: returns<{ type: 'data:list_project_threads_response'; threads: Row[] } | DataRefusal>(),
    toWire: sendInputProjectId,
    fromWire: readProjectId,
  }),
  defineDataOperation({
    name: 'data:resolve_project_path',
    kind: 'resolveProjectPath',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ projectId: text, userId: principal }),
    output: returns<
      | { type: 'data:resolve_project_path_response'; ok: true; path: string }
      | { type: 'data:resolve_project_path_response'; ok: false; error: string }
    >(),
    toWire: sendInputProjectId,
    fromWire: (value, principalUserId) => ({
      projectId: value.projectId,
      userId: principalUserId,
    }),
  }),
  defineDataOperation({
    name: 'data:create_project',
    kind: 'createProject',
    scope: 'projectless',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ name: id, path: id, userId: principal, orgId: z.string().nullable() }),
    output: returns<
      | { type: 'data:create_project_response'; project: Row }
      | { type: 'data:create_project_response'; error: string; errorType: string }
    >(),
    toWire: (input) => ({ name: input.name, path: input.path, organizationId: input.orgId }),
    fromWire: (value, principalUserId) => ({
      name: value.name,
      path: value.path,
      userId: principalUserId,
      orgId: value.organizationId ?? null,
    }),
  }),
  defineDataOperation({
    name: 'data:resolve_agent_execution_profile',
    kind: 'resolveAgentExecutionProfile',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ projectId: text, userId: principal, profileId: optionalText }),
    output: returns<{
      type: 'data:resolve_agent_execution_profile_response';
      profile: Row | null;
      env: { [name: string]: string };
    }>(),
    toWire: (input) => ({
      projectId: input.projectId,
      ...(input.profileId !== undefined && { profileId: input.profileId }),
    }),
    fromWire: (value, principalUserId) => ({
      projectId: value.projectId,
      userId: principalUserId,
      ...(value.profileId !== undefined && { profileId: value.profileId }),
    }),
  }),
] as const;
