/**
 * @domain subdomain: Code Tours
 * @domain subdomain-type: supporting
 * @domain type: service
 * @domain layer: application
 *
 * Spawns a dedicated thread (like an automation run) to inspect the source
 * thread's diff / PR and publish a Code Tour back to the source thread via
 * `"$FUNNY_CODE_TOUR" save <file.json> --thread <sourceThreadId>`.
 */

import type {
  GenerateCodeTourInput,
  GeneratedCodeTourRun,
} from '@funny/shared/contracts/code-tour';
import { errorMessage } from '@funny/shared/errors';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { threads } from '../../db/schema.js';
import { startThreadOnRunner, type RunnerPorts } from '../runner-thread-launcher.js';
import type { CodeTourError } from './service.js';

export type GenerateCodeTourError =
  | CodeTourError
  | { kind: 'runner'; status: number; message: string };

interface SourceThreadRow {
  id: string;
  userId: string;
  projectId: string | null;
  title: string;
  branch: string | null;
  baseBranch: string | null;
  worktreePath: string | null;
  provider: string;
  model: string;
  readOnly: number;
}

function buildCodeTourPrompt(source: SourceThreadRow, input: GenerateCodeTourInput): string {
  const baseBranch = input.baseBranch ?? source.baseBranch ?? undefined;
  const headBranch = input.headBranch ?? source.branch ?? undefined;
  const scope = input.prNumber
    ? `Pull Request #${input.prNumber}${input.prTitle ? ` ("${input.prTitle}")` : ''}`
    : headBranch && baseBranch
      ? `the changes on branch \`${headBranch}\` relative to \`${baseBranch}\``
      : 'the current git changes';

  const lines = [
    `Generate a structured Code Tour for ${scope} using the \`code-tour\` skill and publish it directly to the source thread with:`,
    '',
    '```sh',
    `"$FUNNY_CODE_TOUR" save <path-to-code-tour.json> --thread ${source.id}`,
    '```',
    '',
    'Requirements:',
  ];

  if (source.worktreePath) {
    lines.push(
      `- Inspect the exact git diff inside the source thread's worktree directory: \`${source.worktreePath}\` (use \`git -C "${source.worktreePath}" status\` / \`git -C "${source.worktreePath}" diff\`).`,
    );
  } else {
    lines.push('- Inspect the real git diff in this repository.');
  }

  lines.push(
    '- Verify exact repository-relative file paths and 1-indexed line numbers in the target branch.',
    '- Order guided steps logically for a reviewer (contracts/schema -> backend/logic -> UI -> tests).',
    '- Include an `overviewFlow` interactive SVG diagram whose nodes carry real `ref` (`path`, `startLine`, `endLine`) so clicking nodes jumps to code.',
    '- Include an `overviewMermaid` or step-level Mermaid diagram where sequence/state flow helps.',
    '- Surface real risks, edge cases, and callouts (`critical` / `warning` / `info`).',
    '- Do not modify repository source files. Delete any temporary JSON file after publishing.',
  );

  return lines.join('\n');
}

function loadSourceThread(threadId: string): ResultAsync<SourceThreadRow, GenerateCodeTourError> {
  return ResultAsync.fromPromise(
    db
      .select({
        id: threads.id,
        userId: threads.userId,
        projectId: threads.projectId,
        title: threads.title,
        branch: threads.branch,
        baseBranch: threads.baseBranch,
        worktreePath: threads.worktreePath,
        provider: threads.provider,
        model: threads.model,
        readOnly: threads.readOnly,
      })
      .from(threads)
      .where(eq(threads.id, threadId)),
    (error): GenerateCodeTourError => ({ kind: 'storage', message: errorMessage(error) }),
  ).andThen(([row]) =>
    row
      ? okAsync(row)
      : errAsync<SourceThreadRow, GenerateCodeTourError>({
          kind: 'not-found',
          message: 'Thread not found',
        }),
  );
}

export function generateCodeTourThread(
  userId: string,
  input: GenerateCodeTourInput,
  runnerPorts: RunnerPorts | undefined,
  launch: typeof startThreadOnRunner = startThreadOnRunner,
): ResultAsync<GeneratedCodeTourRun, GenerateCodeTourError> {
  if (!runnerPorts) {
    return errAsync({
      kind: 'runner',
      status: 502,
      message: 'Runner transport is not available to launch a Code Tour thread.',
    });
  }

  return loadSourceThread(input.threadId).andThen((source) => {
    if (source.userId !== userId) {
      return errAsync<GeneratedCodeTourRun, GenerateCodeTourError>({
        kind: 'not-found',
        message: 'Thread not found',
      });
    }
    if (source.readOnly === 1) {
      return errAsync<GeneratedCodeTourRun, GenerateCodeTourError>({
        kind: 'invalid',
        message: 'Code tours cannot be generated for a read-only thread.',
      });
    }
    if (!source.projectId) {
      return errAsync<GeneratedCodeTourRun, GenerateCodeTourError>({
        kind: 'invalid',
        message: 'Code tours require a project thread with git.',
      });
    }

    const title = input.prNumber
      ? `[Code Tour] PR #${input.prNumber}`
      : `[Code Tour] ${source.title || source.branch || 'Review'}`;

    const prompt = buildCodeTourPrompt(source, input);

    return ResultAsync.fromPromise(
      launch(
        {
          userId,
          body: {
            projectId: source.projectId,
            title,
            mode: 'local',
            source: 'automation',
            provider: source.provider,
            model: source.model,
            permissionMode: 'autoEdit',
            prompt,
          },
        },
        runnerPorts,
      ),
      (error): GenerateCodeTourError => ({
        kind: 'runner',
        status: 502,
        message: errorMessage(error),
      }),
    ).andThen((launched) => {
      if (launched.isErr()) {
        return errAsync<GeneratedCodeTourRun, GenerateCodeTourError>({
          kind: 'runner',
          status: launched.error.status,
          message: launched.error.message,
        });
      }
      if (!launched.value.threadId) {
        return errAsync<GeneratedCodeTourRun, GenerateCodeTourError>({
          kind: 'runner',
          status: 502,
          message: 'Runner did not return a thread id.',
        });
      }
      return okAsync({ generatorThreadId: launched.value.threadId });
    });
  });
}
