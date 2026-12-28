/**
 * The prefix of the session cookies' names, or undefined for Better Auth's own
 * (`better-auth`).
 *
 * Browsers do not keep the cookies of two ports of one host apart, so an
 * isolated dev instance (`bun run dev:instance`) on `localhost` would replace
 * the main funny's session cookie at each sign-in, and end its session. Only an
 * instance gets a name of its own: a changed prefix signs everyone out.
 */
export function authCookiePrefix(instance: string | undefined): string | undefined {
  return instance ? `funny-${instance}` : undefined;
}
