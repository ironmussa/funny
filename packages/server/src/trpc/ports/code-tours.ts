import { failure, type ApiFailure, type CodeToursPort } from '@funny/api';

import { codeTourService, type CodeTourError } from '../../services/code-tours/index.js';

const STATUS = { 'not-found': 404, invalid: 400, storage: 500 } as const;

const codeTourFailure = (error: CodeTourError): ApiFailure =>
  failure(STATUS[error.kind], error.message);

const done = () => ({ ok: true as const });

export const codeToursPort: CodeToursPort = {
  async getForThread(userId, threadId) {
    return codeTourService.getForThread(userId, threadId).mapErr(codeTourFailure);
  },
  async save(userId, threadId, document) {
    return codeTourService
      .upsertForThread(userId, threadId, document, { emitTimelineEvent: true })
      .mapErr(codeTourFailure);
  },
  async updateProgress(userId, threadId, progress) {
    return codeTourService.updateProgress(userId, threadId, progress).mapErr(codeTourFailure);
  },
  async remove(userId, threadId) {
    return codeTourService.deleteForThread(userId, threadId).map(done).mapErr(codeTourFailure);
  },
};
