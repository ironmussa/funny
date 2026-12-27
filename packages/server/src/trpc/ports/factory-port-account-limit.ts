/**
 * The account usage limit methods of the `factory` tRPC port (`factory.ts`,
 * openspec factory-account-limit-pause, D7): a member lifts the pause of
 * their own factories with Resume now.
 */

import { failure, type ApiFailure, type FactoryPort } from '@funny/api';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { audit } from '../../lib/audit.js';
import { log } from '../../lib/logger.js';
import { forgetAccountUsage } from '../../services/factory/runs/index.js';
import { storageFailure, type FactoryPortDeps, type FactoryScope } from './factory-port-shared.js';

export function accountLimitPortMethods(
  { accountPauses }: FactoryPortDeps,
  { configured, unblockedSettings }: FactoryScope,
): Pick<FactoryPort, 'resumeAccountLimit'> {
  return {
    async resumeAccountLimit(userId, projectId) {
      return (
        configured(userId, projectId)
          .andThen((factoryId) =>
            accountPauses
              .activeForUser(userId)
              .mapErr(storageFailure)
              .andThen((open) =>
                open.length > 0
                  ? okAsync({ factoryId, open })
                  : errAsync<never, ApiFailure>(
                      failure(404, 'No account usage limit pauses this factory.'),
                    ),
              ),
          )
          .andThen(({ factoryId, open }) =>
            ResultAsync.combine(
              open.map(({ provider }) =>
                accountPauses
                  .resume({ userId, provider })
                  .mapErr(storageFailure)
                  // Before the next tick: the reading that came with the limit would hold the queue in its place.
                  .map(() => forgetAccountUsage({ userId, provider })),
              ),
            ).map(() => {
              audit({
                action: 'factory.account_limit_resumed',
                actorId: userId,
                detail: 'Account usage limit pause lifted by a member',
                meta: { projectId, providers: open.map((pause) => pause.provider).join(',') },
              });
              log.info('Issue factory account-limit pause: resumed', {
                namespace: 'factory',
                transition: 'resumed',
                userId,
                projectId,
              });
              return factoryId;
            }),
          )
          // The held runs see the lift at their next look; the tick admits again.
          .andThen((factoryId) => unblockedSettings(factoryId, userId, projectId))
      );
    },
  };
}
