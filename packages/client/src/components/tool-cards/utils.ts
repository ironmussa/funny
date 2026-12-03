import type { JsonObject } from '@funny/shared/json';
import { useMemo } from 'react';

import { useProjects } from '@/data/projects/hooks';
import { stripAnsi } from '@/lib/ansi-to-html';
import {
  useThreadProjectId,
  useThreadSelector,
  useThreadWorktreePath,
} from '@/stores/thread-context';

import { formatInput, getCallHeaderSummary, getFilePath } from './format-utils';

export * from './format-utils';

/**
 * Hook that returns the current thread's project path (for stripping from absolute file paths).
 */
export function useCurrentProjectPath(): string | undefined {
  const projectId = useThreadProjectId();
  const worktreePath = useThreadWorktreePath();
  const projects = useProjects();
  return useMemo(
    () => worktreePath || projects.find((p) => p.id === projectId)?.path,
    [projects, projectId, worktreePath],
  );
}

export function useCurrentProjectId(): string | undefined {
  return useThreadProjectId();
}

/**
 * Hook returning the active thread's effective provider/model — used by tool
 * cards so their slash-command loaders resolve provider-scoped Agent Resources
 * (e.g. no Claude `.claude` skills when the thread runs on Codex).
 */
export function useCurrentThreadProviderModel(): { provider?: string; model?: string } {
  const provider = useThreadSelector((thr) => thr?.provider) ?? undefined;
  const model = useThreadSelector((thr) => thr?.model) ?? undefined;
  return useMemo(() => ({ provider, model }), [provider, model]);
}

/**
 * The header summary of a call (its file path relative to the project, else
 * its command, pattern, URL, …), one line, without ANSI codes.
 */
export function useCallHeaderSummary(
  call: { name: string; input: string | JsonObject } | undefined,
  t: (key: string) => string,
): string | null {
  const projectPath = useCurrentProjectPath();
  return useMemo(() => {
    if (!call) return null;
    const parsed = formatInput(call.input);
    const filePath = getFilePath(call.name, parsed);
    if (filePath) return makeRelativePath(filePath, projectPath);
    const summary = getCallHeaderSummary(call.name, parsed, t);
    return summary ? (stripAnsi(summary).split('\n')[0] ?? null) : null;
  }, [call, projectPath, t]);
}

/**
 * Strips the project root prefix from an absolute file path to display a shorter relative path.
 * Falls back to the original path if the project path is not a prefix.
 */
export function makeRelativePath(filePath: string, projectPath: string | undefined): string {
  if (!projectPath) return filePath;
  const normalizedFile = filePath.replace(/\\/g, '/');
  const normalizedProject = projectPath.replace(/\\/g, '/').replace(/\/$/, '');
  if (normalizedFile.startsWith(normalizedProject + '/')) {
    return normalizedFile.slice(normalizedProject.length + 1);
  }
  return filePath;
}
