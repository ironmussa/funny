import { toast } from '@/components/ui/toast';
import { openTool } from '@/components/workbench/workbench-controller';
import { api } from '@/lib/api';

interface RequestWalkthroughOptions {
  threadId: string;
  prNumber?: number;
  prTitle?: string;
  baseBranch?: string;
  headBranch?: string;
}

/**
 * Ask the active thread's agent to inspect the diff and publish a structured
 * Review Walkthrough via `$FUNNY_WALKTHROUGH save`.
 */
export async function requestWalkthroughFromAgent(
  opts: RequestWalkthroughOptions,
): Promise<boolean> {
  const scope = opts.prNumber
    ? `Pull Request #${opts.prNumber}${opts.prTitle ? ` ("${opts.prTitle}")` : ''}`
    : opts.headBranch && opts.baseBranch
      ? `the changes on branch \`${opts.headBranch}\` relative to \`${opts.baseBranch}\``
      : 'the current git changes in this workspace';

  const prompt = [
    `Generate a structured Code/PR Review Walkthrough for ${scope} using the \`review-walkthrough\` skill and publish it with \`"$FUNNY_WALKTHROUGH" save <file.json>\`.`,
    '',
    'Requirements:',
    '- Inspect the real git diff and verify exact repository-relative file paths and 1-indexed line numbers.',
    '- Order the guided steps logically for a reviewer (contracts/schema -> backend/logic -> UI -> tests).',
    '- Include an `overviewFlow` interactive SVG diagram whose nodes carry real `ref` (`path`, `startLine`, `endLine`) so clicking nodes jumps to code.',
    '- Include an `overviewMermaid` or step-level Mermaid diagram where sequence/state flow helps.',
    '- Surface real risks, edge cases, and callouts (`critical` / `warning` / `info`).',
    '- Remove any temporary JSON file after running `$FUNNY_WALKTHROUGH save`.',
  ].join('\n');

  const result = await api.sendMessage(opts.threadId, prompt);
  if (result.isErr()) {
    toast.error('Could not request walkthrough', {
      description: result.error.message,
    });
    return false;
  }

  openTool('walkthrough');
  toast.success('Walkthrough requested', {
    description: 'The agent is building your review walkthrough.',
  });
  return true;
}
