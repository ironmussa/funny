/**
 * Pure builder for the `api.sendMessage` opts payload. Used by both the
 * normal-send path and the follow-up dialog path in use-thread-handlers so
 * the same field selection (provider/model/permissionMode/effort + file/symbol
 * refs + baseBranch) lives in one place. No tool list: the thread's tool policy,
 * stored on the thread, decides its tools at every start.
 *
 * Mirrors the structure of `thread-payload.ts` (creation-side); this one
 * targets follow-ups on existing threads.
 */

export interface SendMessageOpts {
  provider?: string;
  model?: string;
  /** PermissionMode — named `mode` in PromptInput's onSubmit. */
  mode?: string;
  effort?: string;
  fileReferences?: { path: string; type?: 'file' | 'folder' }[];
  symbolReferences?: {
    path: string;
    name: string;
    kind: string;
    line: number;
    endLine?: number;
  }[];
  baseBranch?: string;
}

export interface SendMessagePayload {
  provider?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  fileReferences?: { path: string }[];
  symbolReferences?: {
    path: string;
    name: string;
    kind: string;
    line: number;
    endLine?: number;
  }[];
  baseBranch?: string;
}

/**
 * Build the opts payload `api.sendMessage` expects.
 *
 * - `mode` (PromptInput-side name) maps to `permissionMode` (API-side name).
 * - `effort`-bearing path is the only divergence vs the follow-up dialog,
 *   which passes `includeEffort: false`.
 */
export function buildSendMessagePayload(
  opts: SendMessageOpts,
  options: { includeEffort?: boolean } = {},
): SendMessagePayload {
  return {
    provider: opts.provider || undefined,
    model: opts.model || undefined,
    permissionMode: opts.mode || undefined,
    ...(options.includeEffort !== false ? { effort: opts.effort || undefined } : undefined),
    fileReferences: opts.fileReferences,
    symbolReferences: opts.symbolReferences,
    baseBranch: opts.baseBranch,
  };
}
