import type { UpdateProjectRunnerSettingsRequest } from '@funny/shared/runner-protocol';

import { trpc, trpcCall } from './_trpc';

const procedures = trpc.projectRunners;

export const projectRunnersApi = {
  getProjectRunnerSettings: (projectId: string) =>
    trpcCall(() => procedures.settings.query({ projectId })),
  updateProjectRunnerSettings: (projectId: string, data: UpdateProjectRunnerSettingsRequest) =>
    trpcCall(() => procedures.update.mutate({ projectId, data })),
  setGeneralRunner: (runnerId: string) =>
    trpcCall(() => procedures.setGeneralRunner.mutate({ runnerId })),
};
