import { createArtifactService, createPublicFormService, type ArtifactService } from './service.js';

export type { ArtifactError, ArtifactService } from './service.js';

let service: ArtifactService | null = null;

/** The server's artifact service: the owner's operations and the public form's. */
export function artifactService(): ArtifactService {
  service ??= { ...createArtifactService(), ...createPublicFormService() };
  return service;
}
