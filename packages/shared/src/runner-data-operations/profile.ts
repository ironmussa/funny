import { z } from 'zod';

import { defineDataOperation, returns, type DataAck, type Row } from './define.js';
import { noFields, optionalText, principal, struct, text, threadCommand } from './fields.js';
import { decodeStruct } from './struct-codec.js';
import {
  readNothing,
  readPrincipal,
  readThreadId,
  sendInputThreadId,
  sendNothing,
} from './wire.js';

export const PROFILE_OPERATIONS = [
  defineDataOperation({
    name: 'data:get_profile',
    kind: 'getProfile',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ userId: principal }),
    output: returns<{ type: 'data:get_profile_response'; profile: Row | null }>(),
    toWire: sendNothing,
    fromWire: readPrincipal,
  }),
  defineDataOperation({
    name: 'data:get_provider_key',
    kind: 'getProviderKey',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ userId: principal, provider: text }),
    output: returns<{ type: 'data:get_provider_key_response'; key: string | null }>(),
    toWire: (input) => ({ provider: input.provider }),
    fromWire: (value, principalUserId) => ({ userId: principalUserId, provider: value.provider }),
  }),
  defineDataOperation({
    name: 'data:get_github_token',
    kind: 'getGithubToken',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ userId: principal, projectId: optionalText }),
    output: returns<{ type: 'data:get_github_token_response'; token: string | null }>(),
    // `projectId` is not `optional` in the proto: "" means none.
    toWire: (input) => ({ projectId: input.projectId ?? '' }),
    fromWire: (value, principalUserId) => ({
      userId: principalUserId,
      projectId: value.projectId ?? undefined,
    }),
  }),
  // Only a sandbox runner, for its own thread (sandbox-github-app-tokens).
  defineDataOperation({
    name: 'data:get_github_app_token',
    kind: 'getGithubAppToken',
    scope: 'refs',
    sandbox: 'only',
    persistent: false,
    input: threadCommand,
    output: returns<
      | {
          type: 'data:get_github_app_token_response';
          token: string;
          expiresAt: string | number;
          repo: string;
        }
      | { type: 'data:get_github_app_token_response'; error: string; message: string }
    >(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  // The handler adds the owner check `refs` does not make (project-secrets).
  defineDataOperation({
    name: 'data:get_project_secrets',
    kind: 'getProjectSecrets',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: threadCommand,
    output: returns<
      | { type: 'data:get_project_secrets_response'; secrets: Row }
      | {
          type: 'data:get_project_secrets_response';
          error: string;
          message: string;
          secretName?: string;
        }
    >(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:get_minimax_api_key',
    kind: 'getMinimaxApiKey',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ userId: principal }),
    output: returns<{ type: 'data:get_minimax_api_key_response'; key: string | null }>(),
    toWire: sendNothing,
    fromWire: readPrincipal,
  }),
  // The owner's own settings, credentials and tool permissions: they reach the
  // owner's machine, so a sandbox (its agent, a steer sharee) never writes them.
  defineDataOperation({
    name: 'data:update_profile',
    kind: 'updateProfile',
    scope: 'user',
    sandbox: 'never',
    persistent: true,
    input: z.object({ userId: principal, payload: struct }),
    output: returns<{ type: 'data:update_profile_response'; profile: Row }>(),
    toWire: (_input, payload) => ({ updates: payload }),
    fromWire: (value, principalUserId) => ({
      userId: principalUserId,
      payload: decodeStruct(value.updates),
    }),
  }),
  defineDataOperation({
    name: 'data:get_builtin_providers',
    kind: 'getBuiltinProviders',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: noFields,
    output: returns<{ type: 'data:get_builtin_providers_response'; active: string[] | null }>(),
    toWire: sendNothing,
    fromWire: readNothing,
  }),
  defineDataOperation({
    name: 'data:set_builtin_providers',
    kind: 'setBuiltinProviders',
    scope: 'user',
    sandbox: 'never',
    persistent: true,
    input: z.object({ active: z.array(z.string()) }),
    output: returns<DataAck>(),
    toWire: (input) => ({ active: input.active }),
    // proto3 sends no field for an empty list.
    fromWire: (value) => ({ active: value.active ?? [] }),
  }),
] as const;
