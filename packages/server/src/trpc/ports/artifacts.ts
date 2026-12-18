import { failure, type ApiFailure, type ArtifactsPort } from '@funny/api';

import {
  artifactService,
  boardService,
  type ArtifactError,
} from '../../services/artifacts/index.js';

const STATUS = { 'not-found': 404, invalid: 400, limit: 409, conflict: 409, storage: 500 } as const;

/** The HTTP status an artifact refusal answers, the same for tRPC and the public routes. */
const artifactFailure = (error: ArtifactError): ApiFailure =>
  failure(STATUS[error.kind], error.message);

const done = () => ({ ok: true as const });

export const artifactsPort: ArtifactsPort = {
  async list(userId, projectId) {
    return artifactService().list(userId, projectId).mapErr(artifactFailure);
  },
  async get(userId, id) {
    return artifactService().get(userId, id).mapErr(artifactFailure);
  },
  async createForm(userId, data) {
    return artifactService()
      .createForm({ userId, ...data })
      .mapErr(artifactFailure);
  },
  async remove(userId, id) {
    return artifactService().remove(userId, id).map(done).mapErr(artifactFailure);
  },
  async createLink(userId, id, label) {
    return artifactService().createLink(userId, id, label).mapErr(artifactFailure);
  },
  async revokeLink(userId, id, linkId) {
    return artifactService().revokeLink(userId, id, linkId).map(done).mapErr(artifactFailure);
  },
  async board(userId, id) {
    return boardService().read(userId, id).mapErr(artifactFailure);
  },
  async answersMarkdown(userId, id, linkId) {
    return artifactService()
      .answersMarkdown(userId, id, linkId)
      .map((markdown) => ({ markdown }))
      .mapErr(artifactFailure);
  },
};
