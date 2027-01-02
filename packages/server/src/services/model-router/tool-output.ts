const FAILED_OUTPUT = /^\s*(<tool_use_error>|Exit code [1-9]|Error:)/;

/** Whether the start of a tool call's output says the call failed. */
export function isFailedOutput(output: string | null): boolean {
  return FAILED_OUTPUT.test(output ?? '');
}
