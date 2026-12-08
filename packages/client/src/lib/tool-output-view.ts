/**
 * How the thread view shows a tool-call output it holds truncated
 * (`@funny/shared/tool-output`): the head, a marker naming what was left
 * out, and the tail, as one text the tool cards render like any output.
 * The helpers live in `@funny/shared/tool-output`, shared with client-gpuix.
 */

export {
  composeTruncatedOutput,
  formatOutputSize,
  isTruncatedToolOutput,
} from '@funny/shared/tool-output';
