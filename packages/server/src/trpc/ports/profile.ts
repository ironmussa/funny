/**
 * The user's own profile, for both `/api/profile` (REST) and the `profile` tRPC
 * router. Every method acts on the caller only.
 */

import { failure, type ProfilePort } from '@funny/api';
import { DEFAULT_AUTO_MODEL_LEVELS } from '@funny/shared/contracts/auto-model';
import {
  DEFAULT_DEVICE_MAX_EMULATORS,
  DEFAULT_THREAD_RECAP_MIN_ABSENCE_MINUTES,
} from '@funny/shared/contracts/profile';
import { DEFAULT_THREAD_MESSAGE_LIMITS } from '@funny/shared/contracts/thread-messages';
import { err, ok } from 'neverthrow';

import * as ps from '../../services/profile-service.js';

/** The profile of a user who never saved one. */
const defaultProfile = (userId: string) => ({
  userId,
  gitName: null,
  gitEmail: null,
  providerKeys: {},
  hasGithubToken: false,
  hasAssemblyaiKey: false,
  setupCompleted: false,
  defaultEditor: null,
  useInternalEditor: null,
  terminalShell: null,
  toolPermissions: null,
  theme: null,
  utilityModel: null,
  threadRecapEnabled: true,
  threadRecapMinAbsenceMinutes: DEFAULT_THREAD_RECAP_MIN_ABSENCE_MINUTES,
  desktopToolsEnabled: false,
  desktopFramesEnabled: true,
  desktopCursorEnabled: true,
  desktopHeadedEnabled: false,
  deviceMaxEmulators: DEFAULT_DEVICE_MAX_EMULATORS,
  threadMessageLimits: { ...DEFAULT_THREAD_MESSAGE_LIMITS },
  agentThreadModels: null,
  autoModelLevels: { ...DEFAULT_AUTO_MODEL_LEVELS },
});

export const profilePort: ProfilePort = {
  async get(userId) {
    return ok((await ps.getProfile(userId)) ?? defaultProfile(userId));
  },

  async update(userId, data) {
    return ok(await ps.upsertProfile(userId, data));
  },

  async transcribeToken(userId) {
    const apiKey = await ps.getProviderKey(userId, 'assemblyai');
    if (!apiKey) return err(failure(400, 'AssemblyAI API key not configured'));

    const res = await fetch('https://streaming.assemblyai.com/v3/token?expires_in_seconds=600', {
      headers: { Authorization: apiKey },
    });
    if (!res.ok) {
      const body = await res.text();
      return err(failure(502, `Token request failed: ${res.status} ${body}`));
    }
    // SAFETY: AssemblyAI's /v3/token answers `{ token }` on a 2xx (checked above); the
    // value is passed on as received.
    const data = (await res.json()) as { token: string };
    return ok({ token: data.token });
  },

  async setupCompleted(userId) {
    return ok({ setupCompleted: await ps.isSetupCompleted(userId) });
  },

  async runnerInviteToken(userId) {
    return ok({ token: await ps.getOrCreateRunnerInviteToken(userId) });
  },

  async rotateRunnerInviteToken(userId) {
    return ok({ token: await ps.rotateRunnerInviteToken(userId) });
  },
};
