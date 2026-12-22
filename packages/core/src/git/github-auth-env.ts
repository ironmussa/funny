import type { EnvOverrides } from './process.js';

/** The only origin a GitHub token is sent to. */
export const GITHUB_HTTPS = 'https://github.com/';

/**
 * The environment that authenticates git to GitHub with `token`: an
 * `http.<url>.extraHeader` scoped to https://github.com/, so another host git
 * contacts in the same command gets nothing. Prompts are always off.
 */
export function githubAuthEnv(token: string | null | undefined): EnvOverrides {
  const env: EnvOverrides = { GIT_TERMINAL_PROMPT: '0' };
  if (!token) return env;
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  env.GIT_CONFIG_COUNT = '1';
  env.GIT_CONFIG_KEY_0 = `http.${GITHUB_HTTPS}.extraHeader`;
  env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  return env;
}
