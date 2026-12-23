/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * The GitHub account the deployment's App should be created on (openspec
 * github-app-one-click-connect, D5): the one that owns the project's
 * repository. A private App only installs on its own account, so an App created
 * elsewhere would not reach the repository. GitHub is asked without a token.
 */

import type { GithubFetch } from '@funny/core/github-app';
import type { GithubAppAccount } from '@funny/shared/contracts/github-app';
import { z } from 'zod';

import { log } from '../../lib/logger.js';

const accountSchema = z.object({
  login: z.string().min(1),
  type: z.enum(['User', 'Organization']),
});

/** The account that owns `repo` (`owner/name`), or null when GitHub did not say. */
export async function repoOwnerAccount(
  github: GithubFetch,
  repo: string,
): Promise<GithubAppAccount | null> {
  try {
    const owner = repo.split('/')[0] ?? '';
    const res = await github(`/users/${encodeURIComponent(owner)}`, { auth: null });
    if (!res.ok) return null;
    const account = accountSchema.safeParse(await res.json());
    if (!account.success) return null;
    return {
      login: account.data.login,
      type: account.data.type === 'Organization' ? 'org' : 'user',
    };
  } catch (error) {
    log.warn('Could not read the account that owns the repository', {
      namespace: 'github-app',
      error: String(error),
    });
    return null;
  }
}
