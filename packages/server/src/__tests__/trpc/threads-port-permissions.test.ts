/**
 * The approval fields of a thread detail: after a reload, the client renders
 * an approval card only with the structured capability, so an active request
 * must carry it whatever the provider (Codex, a gated ACP provider such as
 * Antigravity, or an external ACP extension).
 */
import { describe, expect, test } from 'bun:test';

import type { PendingPermissionRequest } from '@funny/shared';

import { permissionFields } from '../../trpc/ports/threads.js';

const pending: PendingPermissionRequest = {
  requestId: 'request-1',
  threadId: 'thread-1',
  runId: 'session-1',
  transport: 'codex-acp',
  toolCallId: 'call-1',
  toolName: 'Bash',
  toolInput: 'echo hi',
  canAlwaysAllow: true,
  canDeny: true,
  requestedAt: '2026-12-12T00:00:00.000Z',
};

describe('permissionFields', () => {
  test.each(['codex', 'antigravity', 'gemini', 'my-external-acp'])(
    'an active %s request carries the structured capability',
    (provider) => {
      expect(permissionFields(provider, pending)).toEqual({
        pendingPermissionRequest: pending,
        permissionApprovalCapability: { kind: 'structured', transport: 'codex-acp' },
      });
    },
  );

  test('Codex without a request reports approvals as unavailable', () => {
    expect(permissionFields('codex', null)).toEqual({
      permissionApprovalCapability: {
        kind: 'unavailable',
        reason: 'codex-sdk-no-interactive-approval',
      },
    });
  });

  test('another provider without a request has no approval fields', () => {
    expect(permissionFields('antigravity', undefined)).toEqual({});
  });
});
