import {
  createThreadCommandController,
  type PromptAgentSettings,
  type StoreApi,
  type ThreadCommandPorts,
  type ThreadWorkspaceState,
} from '@funny/client-core';
import { definedJsonFields, type JsonObject, type JsonValue } from '@funny/shared/json';

import type { NativeClientComposition } from '../platform/composition';
import { nativeJsonRequest } from './native-api';

/** The follow-up body's agent fields: only the settings the composer chose. */
export function agentFields(agent: PromptAgentSettings | undefined): JsonObject {
  return definedJsonFields({
    provider: agent?.provider,
    model: agent?.model,
    permissionMode: agent?.permissionMode,
    effort: agent?.effort,
  });
}

export function createNativeThreadCommands(options: {
  composition: NativeClientComposition;
  workspace: StoreApi<ThreadWorkspaceState>;
}) {
  const request = <T>(path: string, body?: JsonValue): Promise<T> =>
    nativeJsonRequest<T>({
      platform: options.composition.platform,
      path,
      method: 'POST',
      body,
      clientOrigin: options.composition.clientOrigin,
    });
  const ports: ThreadCommandPorts = {
    async submitPrompt(input) {
      await request(`/threads/${encodeURIComponent(input.threadId)}/message`, {
        content: input.content,
        ...agentFields(input.agent),
      });
    },
    async stopRun(threadId) {
      await request(`/threads/${encodeURIComponent(threadId)}/stop`);
    },
    async resumeRun(input) {
      await request(`/threads/${encodeURIComponent(input.threadId)}/message`, {
        content: input.content,
        ...agentFields(input.agent),
      });
    },
    async respondPermission(input) {
      await request(
        `/threads/${encodeURIComponent(input.threadId)}/permission-requests/${encodeURIComponent(input.requestId)}/respond`,
        { decision: input.decision },
      );
    },
  };
  return createThreadCommandController({ store: options.workspace, ports });
}
