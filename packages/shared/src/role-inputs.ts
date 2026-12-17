/**
 * The role inputs a read-only thread is created with: files the runner writes
 * outside the checkout (`$FUNNY_ROLE_INPUTS/<name>`) for the agent to read.
 * The runner refuses a thread whose inputs break these rules, so the server
 * builds its inputs against the same ones.
 */

/** A role input's file name: lower-case letters, digits and dashes, then `.md`. */
export const ROLE_INPUT_NAME = /^[a-z0-9-]{1,40}\.md$/;

/** The most role inputs a thread is created with. */
export const MAX_ROLE_INPUTS = 5;

/** The most characters in one role input. */
export const MAX_ROLE_INPUT_LENGTH = 200_000;

/** What breaks the rules in `inputs`, or null when the runner accepts them. */
export function roleInputsProblem(inputs: Record<string, string>): string | null {
  const names = Object.keys(inputs);
  if (names.length > MAX_ROLE_INPUTS) return `At most ${MAX_ROLE_INPUTS} role inputs`;
  const bad = names.find((name) => !ROLE_INPUT_NAME.test(name));
  if (bad !== undefined) return `Role input name "${bad}" is not a lower-case .md file name`;
  const long = names.find((name) => inputs[name]!.length > MAX_ROLE_INPUT_LENGTH);
  if (long !== undefined) return `Role input "${long}" is longer than ${MAX_ROLE_INPUT_LENGTH}`;
  return null;
}
