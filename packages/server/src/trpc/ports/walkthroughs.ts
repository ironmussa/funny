import { failure, type ApiFailure, type WalkthroughsPort } from '@funny/api';

import { walkthroughService, type WalkthroughError } from '../../services/walkthroughs/index.js';

const STATUS = { 'not-found': 404, invalid: 400, storage: 500 } as const;

const walkthroughFailure = (error: WalkthroughError): ApiFailure =>
  failure(STATUS[error.kind], error.message);

const done = () => ({ ok: true as const });

export const walkthroughsPort: WalkthroughsPort = {
  async getForThread(userId, threadId) {
    return walkthroughService.getForThread(userId, threadId).mapErr(walkthroughFailure);
  },
  async save(userId, threadId, document) {
    return walkthroughService
      .upsertForThread(userId, threadId, document, { emitTimelineEvent: true })
      .mapErr(walkthroughFailure);
  },
  async updateProgress(userId, threadId, progress) {
    return walkthroughService.updateProgress(userId, threadId, progress).mapErr(walkthroughFailure);
  },
  async remove(userId, threadId) {
    return walkthroughService
      .deleteForThread(userId, threadId)
      .map(done)
      .mapErr(walkthroughFailure);
  },
};
