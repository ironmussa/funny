/**
 * The message the runtime wrote for the agent when a job ended (`renderCompletion`
 * in `agent-job-manager.ts`). Cards saved before the runtime stored the log tail
 * alone hold this whole message as their output.
 */
const COMPLETION_MESSAGE =
  /^[^\n]*(?:Background|Command) [^\n]*\n\nCommand: [\s\S]*?\n\nLast output:\n([\s\S]*?)\n\nRe-check and continue, or conclude\.\s*$/;

/** The job's own output: the log tail, out of the agent's message when the card holds that. */
export function jobOutput(output: string | undefined): string | undefined {
  if (!output) return output;
  return COMPLETION_MESSAGE.exec(output)?.[1] ?? output;
}
