import { secretNamesPromptBlock, type SecretValue } from '@funny/shared/project-secrets';

import type { SecretFileEntry } from './secret-files.js';

/** Wrap project-level instructions in the tag block the agent recognizes. */
export function projectInstructionsBlock(projectSystemPrompt: string): string {
  return `[PROJECT INSTRUCTIONS]\n${projectSystemPrompt}\n[/PROJECT INSTRUCTIONS]`;
}

function assetsBlock(assetsDir: string): string {
  return `[PREVIEWABLE ASSETS]\nWrite any images, videos, or other media you want the user to preview inline to ${assetsDir} (also available as the $FUNNY_ASSETS_DIR environment variable). Files there are served to the UI for inline preview even though they live outside the project tree. Reference them in your replies by their absolute path.\n[/PREVIEWABLE ASSETS]`;
}

/**
 * The `[SECRET FILES]` block of the system prompt: the thread's live files by
 * name and id, never a value, so an agent that lost the answer's message (a
 * summary, a new session) uses the file instead of asking again.
 */
function secretFilesPromptBlock(files: readonly SecretFileEntry[]): string | undefined {
  if (files.length === 0) return undefined;
  const lines = files.map(
    (file) =>
      `- ${file.name ?? '(name unknown)'}: "$FUNNY_SECRET_FILES_DIR/${file.requestId}" ` +
      `until ${file.expiresAt}`,
  );
  return [
    '[SECRET FILES]',
    'The user already gave you these secrets as files (funny_request_secret, delivery ' +
      '"file"). Read one only inside the command that needs it, for example ' +
      'tool --token "$(cat "$FUNNY_SECRET_FILES_DIR/<id>")". Never print it, copy it or ' +
      'write it anywhere else, and do not ask for these again.',
    ...lines,
    '[/SECRET FILES]',
  ].join('\n');
}

/**
 * Assemble the system prefix sent alongside the prompt. Returns undefined when
 * no section applies.
 */
export function buildSystemPrefix(parts: {
  /** Deep Agent template prompt (only when the thread has a template). */
  templateSystemPrompt?: string;
  projectSystemPrompt?: string | null;
  assetsDir?: string;
  resumePrefix?: string | null;
  /** The project secrets this start delivers: their names (never values) are listed. */
  secrets?: readonly Pick<SecretValue, 'name' | 'description'>[];
  /** The thread's live secret files: their names and ids (never values) are listed. */
  secretFiles?: readonly SecretFileEntry[];
}): string | undefined {
  const { templateSystemPrompt, projectSystemPrompt, assetsDir, resumePrefix, secrets } = parts;
  const { secretFiles } = parts;
  return (
    [
      templateSystemPrompt
        ? `[AGENT TEMPLATE]\n${templateSystemPrompt}\n[/AGENT TEMPLATE]`
        : undefined,
      projectSystemPrompt ? projectInstructionsBlock(projectSystemPrompt) : undefined,
      assetsDir ? assetsBlock(assetsDir) : undefined,
      secrets ? secretNamesPromptBlock(secrets) : undefined,
      secretFiles ? secretFilesPromptBlock(secretFiles) : undefined,
      resumePrefix,
    ]
      .filter(Boolean)
      .join('\n\n') || undefined
  );
}
