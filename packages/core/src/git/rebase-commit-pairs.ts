import { ResultAsync } from 'neverthrow';

import { type RebasedCheckouts, rebaseStartKey } from './checkout-heads.js';
import type { GitRebaseCommitPair, GitRebaseReflogEvent } from './log.js';
import { execute, gitRead, ProcessOutputTooLargeError } from './process.js';
import { cachedRebasePairs, type RebasePairsComputation } from './rebase-pairs-cache.js';

interface PatchCandidate {
  hash: string;
  shortHash: string;
  subject: string;
  parents: string[];
}

/** The commits a replayed one may be a copy of. */
interface PatchCandidates {
  patchIdsByHash: Map<string, string>;
  byPatchId: Map<string, PatchCandidate[]>;
  bySubject: Map<string, PatchCandidate[]>;
  byHash: Map<string, PatchCandidate>;
}

/**
 * Pair each commit a rebase replayed with the commit it was copied from, by
 * stable patch id and then by subject, first among the commits its branch had
 * when the rebase began: another branch may hold copies of them. The graph draws these pairs as copy
 * links, so they are needed on every load; the cache keeps them per repository
 * until a new rebase reaches the reflog.
 */
export async function enrichRebaseEventsWithCommitPairs(
  cwd: string,
  events: GitRebaseReflogEvent[],
  candidateLimit: number,
  { repository, startedFrom }: RebasedCheckouts,
): Promise<GitRebaseReflogEvent[]> {
  if (events.length === 0) return events;
  const pairsByEvent = await cachedRebasePairs(repository, events, candidateLimit, () =>
    computeRebaseCommitPairs(cwd, events, candidateLimit, startedFrom),
  );
  return events.map((event, index) => ({ ...event, commitPairs: pairsByEvent[index] ?? [] }));
}

async function computeRebaseCommitPairs(
  cwd: string,
  events: GitRebaseReflogEvent[],
  candidateLimit: number,
  startedFrom: RebasedCheckouts['startedFrom'],
): Promise<RebasePairsComputation> {
  const eventHashes = new Set(events.flatMap((event) => event.commitHashes));
  const replayedSubjects = new Set(
    events.flatMap((event) =>
      event.steps
        .filter((step) => step.action === 'pick' || step.action === 'continue')
        .map((step) => normalizeSubject(step.message)),
    ),
  );
  const candidates = await getRebasePatchCandidates(cwd, Math.max(candidateLimit, 500));
  const relevantCandidates = (candidates ?? []).filter(
    (candidate) =>
      eventHashes.has(candidate.hash) || replayedSubjects.has(normalizeSubject(candidate.subject)),
  );
  const candidateByHash = new Map(
    relevantCandidates.map((candidate) => [candidate.hash, candidate]),
  );
  const hashesToFingerprint = new Set<string>([
    ...relevantCandidates.map((candidate) => candidate.hash),
    ...eventHashes,
  ]);
  const patchIds = await getStablePatchIds(cwd, [...hashesToFingerprint]);
  const patchIdsByHash = patchIds ?? new Map<string, string>();
  const candidatesByPatchId = new Map<string, PatchCandidate[]>();
  const candidatesBySubject = new Map<string, PatchCandidate[]>();
  for (const candidate of relevantCandidates) {
    const subjectKey = normalizeSubject(candidate.subject);
    const subjectMatches = candidatesBySubject.get(subjectKey);
    if (subjectMatches) subjectMatches.push(candidate);
    else candidatesBySubject.set(subjectKey, [candidate]);

    const patchId = patchIdsByHash.get(candidate.hash);
    if (!patchId) continue;
    const existing = candidatesByPatchId.get(patchId);
    if (existing) existing.push(candidate);
    else candidatesByPatchId.set(patchId, [candidate]);
  }

  const lookup: PatchCandidates = {
    patchIdsByHash,
    byPatchId: candidatesByPatchId,
    bySubject: candidatesBySubject,
    byHash: candidateByHash,
  };
  const parentsByHash = new Map(candidates?.map(({ hash, parents }) => [hash, parents]));
  return {
    complete: candidates !== null && patchIds !== null,
    pairsByEvent: events.map((event) => {
      const tip = tipBeforeRebase(event, startedFrom);
      return inferCommitPairsForEvent(event, lookup, tip ? historyOf(tip, parentsByHash) : null);
    }),
  };
}

/** The commit the rebased branch was on when the rebase began, when the reflog says it. */
function tipBeforeRebase(
  event: GitRebaseReflogEvent,
  startedFrom: RebasedCheckouts['startedFrom'],
): string | undefined {
  const start = event.steps.find((step) => step.action === 'start');
  if (!start?.timestamp) return undefined;
  const [head] = start.selector.split('@{');
  return startedFrom.get(rebaseStartKey(head, Date.parse(start.timestamp), start.hash));
}

/** `tip` and its ancestors, as far as the known commits reach. */
function historyOf(tip: string, parentsByHash: Map<string, string[]>): Set<string> {
  const history = new Set([tip]);
  // A set visits what is added while it is iterated.
  for (const hash of history) {
    for (const parent of parentsByHash.get(hash) ?? []) history.add(parent);
  }
  return history;
}

/** Commits that may be the originals of rebased ones; `null` when git failed. */
async function getRebasePatchCandidates(
  cwd: string,
  limit: number,
): Promise<PatchCandidate[] | null> {
  const FIELD_SEP = '\x1f';
  const result = await gitRead(
    [
      'log',
      '--all',
      '--reflog',
      `--format=%H${FIELD_SEP}%h${FIELD_SEP}%P${FIELD_SEP}%s`,
      '-n',
      String(limit),
    ],
    { cwd, reject: false },
  );
  if (result.exitCode !== 0) return null;
  if (!result.stdout.trim()) return [];
  const byHash = new Map<string, PatchCandidate>();
  for (const line of result.stdout.split('\n')) {
    const [hash, shortHash, parents, subject] = line.split(FIELD_SEP);
    if (!hash || byHash.has(hash)) continue;
    byHash.set(hash, { hash, shortHash, subject, parents: parents.split(' ').filter(Boolean) });
  }
  return [...byHash.values()];
}

/** Commits whose patches one `git show` prints. */
const PATCH_BATCH_COMMITS = 50;

/**
 * Stable patch id per commit hash; `null` when git failed. Reads the patches in
 * batches, one after the other, since those of every commit together can be of
 * any size. A batch over the output cap is split in two; a commit over it by
 * itself is left without a patch id, so it can only be paired by its subject.
 */
async function getStablePatchIds(
  cwd: string,
  hashes: string[],
): Promise<Map<string, string> | null> {
  const byHash = new Map<string, string>();
  const batches: string[][] = [];
  for (let start = 0; start < hashes.length; start += PATCH_BATCH_COMMITS) {
    batches.push(hashes.slice(start, start + PATCH_BATCH_COMMITS));
  }
  for (let batch = batches.pop(); batch; batch = batches.pop()) {
    const patchIds = await readPatchIds(cwd, batch);
    if (patchIds.isOk()) {
      for (const [hash, patchId] of patchIds.value) byHash.set(hash, patchId);
      continue;
    }
    if (patchIds.error !== 'too-large') return null;
    if (batch.length === 1) continue;
    const middle = Math.ceil(batch.length / 2);
    batches.push(batch.slice(0, middle), batch.slice(middle));
  }
  return byHash;
}

type PatchIdFailure = 'too-large' | 'git-failed';

/** `[hash, patch id]` of the commits in one batch that have a patch. */
function readPatchIds(
  cwd: string,
  hashes: string[],
): ResultAsync<Array<[string, string]>, PatchIdFailure> {
  const patchIds = gitRead(['show', '--pretty=format:commit %H', '--patch', ...hashes], {
    cwd,
    maxOutputBytes: 20 * 1024 * 1024,
  }).then(({ stdout }) =>
    execute('git', ['patch-id', '--stable'], {
      cwd,
      stdin: stdout,
      maxOutputBytes: 5 * 1024 * 1024,
    }),
  );
  return ResultAsync.fromPromise(patchIds, (error): PatchIdFailure =>
    error instanceof ProcessOutputTooLargeError ? 'too-large' : 'git-failed',
  ).map(({ stdout }) =>
    stdout.split('\n').flatMap((line): Array<[string, string]> => {
      const [patchId, hash] = line.trim().split(/\s+/);
      return patchId && hash ? [[hash, patchId]] : [];
    }),
  );
}

/** A commit the rebase replayed: an actual step, or a bare rewritten hash. */
interface ReplayedCommit {
  hash: string;
  shortHash: string;
  message: string;
}

/**
 * The steps a rebase replayed. Falls back to the event's rewritten hashes when
 * the reflog recorded no pick/continue steps (e.g. an autosquash summary).
 */
function resolveReplayedCommits(
  event: GitRebaseReflogEvent,
  candidateByHash: Map<string, PatchCandidate>,
): ReplayedCommit[] {
  const replayedSteps = event.steps.filter(
    (step) => step.action === 'pick' || step.action === 'continue',
  );
  if (replayedSteps.length > 0) return replayedSteps;
  return event.commitHashes.map((hash) => ({
    hash,
    shortHash: candidateByHash.get(hash)?.shortHash ?? hash.slice(0, 7),
    message: candidateByHash.get(hash)?.subject ?? '',
  }));
}

/**
 * The commit a replayed step was copied from, by stable patch id, else subject:
 * one of the branch's own `history` when it has it, else any.
 */
function findOriginalForStep(
  step: ReplayedCommit,
  candidates: PatchCandidates,
  rewrittenHashes: Set<string>,
  history: Set<string> | null,
): PatchCandidate | null {
  const patchId = candidates.patchIdsByHash.get(step.hash);
  const pools = [
    (patchId && candidates.byPatchId.get(patchId)) || [],
    candidates.bySubject.get(normalizeSubject(step.message)) ?? [],
  ];
  const own = history ? pools.map((pool) => pool.filter(({ hash }) => history.has(hash))) : [];
  for (const pool of [...own, ...pools]) {
    const original = selectOriginalCandidate(pool, step.hash, step.message, rewrittenHashes);
    if (original) return original;
  }
  return null;
}

function inferCommitPairsForEvent(
  event: GitRebaseReflogEvent,
  candidates: PatchCandidates,
  history: Set<string> | null,
): GitRebaseCommitPair[] {
  const rewrittenHashes = new Set(event.commitHashes);
  const replayed = resolveReplayedCommits(event, candidates.byHash);
  const pairs: GitRebaseCommitPair[] = [];
  const seen = new Set<string>();

  for (const step of replayed) {
    const original = findOriginalForStep(step, candidates, rewrittenHashes, history);
    if (!original) continue;
    const key = `${original.hash}->${step.hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({
      originalHash: original.hash,
      originalShortHash: original.shortHash,
      rebasedHash: step.hash,
      rebasedShortHash: step.shortHash,
      subject: step.message || original.subject,
    });
  }

  return pairs;
}

function selectOriginalCandidate(
  candidates: PatchCandidate[],
  rebasedHash: string,
  subject: string,
  rewrittenHashes: Set<string>,
): PatchCandidate | null {
  const pool = candidates.filter(
    (candidate) => candidate.hash !== rebasedHash && !rewrittenHashes.has(candidate.hash),
  );
  if (pool.length === 0) return null;
  return (
    pool.find((candidate) => normalizeSubject(candidate.subject) === normalizeSubject(subject)) ??
    pool[0]
  );
}

function normalizeSubject(subject: string): string {
  return subject.trim().replace(/\s+/g, ' ');
}
