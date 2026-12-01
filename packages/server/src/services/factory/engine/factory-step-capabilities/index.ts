/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The step capabilities of a factory run (openspec factory-step-capabilities):
 * built once per flow attempt, each step module takes the ones it uses
 * (`Pick<StepCapabilities, …>`) instead of the whole dependency bag.
 *
 * No capability has an optional member: a feature a host lacks is `null`, or
 * an implementation that answers "none" (checked below at compile time).
 */

import type { RunCoordination, RunPaths, RunSpecStage, RunStacking } from './coordination.js';
import type { RunGatePolicy, RunGates } from './gates.js';
import type { RunIssue } from './issue.js';
import type { RunPullRequest } from './pull-request.js';
import type { RunApprovals, RunRecord, RunSnapshot } from './record.js';
import type { AgentOptionSources, RunThreads } from './threads.js';

export type * from './coordination.js';
export type * from './gates.js';
export type * from './issue.js';
export type * from './pull-request.js';
export type * from './record.js';
export type * from './threads.js';

/** Every capability of one run's flow attempt. */
export interface StepCapabilities {
  record: RunRecord;
  threads: RunThreads;
  issue: RunIssue;
  pullRequest: RunPullRequest;
  gates: RunGates;
  coordination: RunCoordination;
}

/** The keys of `T` declared optional (`?:`). */
type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];
/** `true` when `T` declares no optional member; otherwise the names of the ones it declares. */
type NoOptional<T> = [OptionalKeys<T>] extends [never] ? true : OptionalKeys<T>;

/**
 * Fails to compile when a capability, or a group inside one, declares an
 * optional member (design D4): the error names the member. Nothing imports
 * it: compiling this file is the check.
 */
// fallow-ignore-next-line unused-type
export type CapabilitiesHaveNoOptionalMembers = [
  Expect<NoOptional<StepCapabilities>>,
  Expect<NoOptional<RunRecord>>,
  Expect<NoOptional<RunSnapshot>>,
  Expect<NoOptional<RunApprovals>>,
  Expect<NoOptional<RunThreads>>,
  Expect<NoOptional<AgentOptionSources>>,
  Expect<NoOptional<RunIssue>>,
  Expect<NoOptional<RunPullRequest>>,
  Expect<NoOptional<RunGates>>,
  Expect<NoOptional<RunGatePolicy>>,
  Expect<NoOptional<RunCoordination>>,
  Expect<NoOptional<RunPaths>>,
  Expect<NoOptional<RunStacking>>,
  Expect<NoOptional<RunSpecStage>>,
];
type Expect<T extends true> = T;
