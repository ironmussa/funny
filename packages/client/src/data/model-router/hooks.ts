import { judgeModelOf } from '@funny/shared/contracts/auto-model-judge';
import { PROVIDER_IDS } from '@funny/shared/provider-descriptors';

import { useDataQuery } from '../hooks';
import { useProfile } from '../profile/hooks';
import { useRunnerProviders } from '../runner/hooks';
import { modelRouterQuery } from './queries';

const AGENT_PROVIDERS: ReadonlySet<string> = new Set(PROVIDER_IDS);

/** Whether the user's runner can ask a model how hard a message is; false until known. */
function useRunnerJudge(): boolean {
  const { availableProviders, hasRunner } = useRunnerProviders();
  const profile = useProfile();
  if (!profile || !hasRunner) return false;
  const judge = judgeModelOf(profile.utilityModel ?? null);
  if (!judge) return false;
  const provider = judge.provider === 'claude-sdk' ? 'claude' : judge.provider;
  // An LLM API needs no program on the runner. A runner that has not said what it
  // has is not held back, as in the rest of the picker.
  return (
    !AGENT_PROVIDERS.has(provider) || !availableProviders || availableProviders.includes(provider)
  );
}

/**
 * Whether the picker may offer the automatic model: a model of the user's, or
 * the server's own classifier, can judge a message. False until one is known to.
 */
export function useAutoModelAvailable(): boolean {
  const judge = useRunnerJudge();
  const classifier = useDataQuery(modelRouterQuery).data?.available === true;
  return judge || classifier;
}
