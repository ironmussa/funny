/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Reads and validates `.funny/factory.yaml` from the repository's default
 * branch at a single commit (openspec factory-definition-and-measurement, D2).
 * Never reads a non-default branch.
 */

import {
  FACTORY_DEFINITION_PATH,
  type FactoryDefinition,
} from '@funny/shared/contracts/factory-definition';
import { err, ok, type Result } from 'neverthrow';

import { parseFactoryDefinitionYaml } from '../definition/index.js';
import type { LoadFactoryFlowDeps } from './factory-flow.js';

type FlowReadError =
  Awaited<ReturnType<LoadFactoryFlowDeps['readDefaultBranchFile']>> extends Result<unknown, infer E>
    ? E
    : never;

export type LoadedFactoryDefinition =
  | { status: 'absent'; commit: string | null; definition: null }
  | { status: 'valid'; commit: string | null; definition: FactoryDefinition }
  | { status: 'invalid'; commit: string | null; errors: string[] };

async function readAtDefaultBranch(
  deps: LoadFactoryFlowDeps,
  pinnedCommit?: string | null,
): Promise<Result<{ commit: string | null; content: string | null }, FlowReadError>> {
  if (pinnedCommit && deps.readFileAt) {
    const file = await deps.readFileAt(FACTORY_DEFINITION_PATH, pinnedCommit);
    return file.map((content) => ({ commit: pinnedCommit, content }));
  }
  if (deps.defaultBranchHead && deps.readFileAt) {
    const head = await deps.defaultBranchHead();
    if (head.isErr()) return err(head.error);
    const file = await deps.readFileAt(FACTORY_DEFINITION_PATH, head.value.sha);
    return file.map((content) => ({ commit: head.value.sha, content }));
  }
  const file = await deps.readDefaultBranchFile(FACTORY_DEFINITION_PATH);
  return file.map((content) => ({ commit: null, content }));
}

export async function loadFactoryDefinition(
  deps: LoadFactoryFlowDeps,
  pinnedCommit?: string | null,
): Promise<Result<LoadedFactoryDefinition, FlowReadError>> {
  const read = await readAtDefaultBranch(deps, pinnedCommit);
  if (read.isErr()) return err(read.error);
  const { commit, content } = read.value;
  if (content === null) {
    return ok({ status: 'absent', commit, definition: null });
  }
  const parsed = parseFactoryDefinitionYaml(content);
  if (!parsed.ok) {
    return ok({ status: 'invalid', commit, errors: parsed.errors });
  }
  return ok({ status: 'valid', commit, definition: parsed.value });
}
