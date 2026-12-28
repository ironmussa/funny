// The check of `.funny/automations/claude-releases.yaml`: what Anthropic published
// that this repository does not have yet, one line of JSON each.
//
//   bun scripts/claude-releases.ts
//
// Three kinds of finding:
//   claude-code-behind     the pinned Claude Code is weeks older than the newest one
//   new-model:<id>         a model newer than every one of its family in the registry
//   model-retires:<id>     a model of the registry with a date on which it stops
//
// The models come from the types of Anthropic's own SDK, and the version that added
// one from Claude Code's changelog: all public, read without a key. Fails when one of
// them cannot be read, or no longer has the form this script knows.

import pinnedVersion from '../packages/shared/src/claude-code-version.json';
import { MODEL_REGISTRY } from '../packages/shared/src/models';
import { dayOf, daysAgo } from './lib/abbacchio-query';

const REGISTRY = 'https://registry.npmjs.org';
const FILES = 'https://unpkg.com';
const CHANGELOG = 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md';
const TIMEOUT_MS = 30_000;

/** A new version comes out most days: only a pin that was left behind is a finding. */
const BEHIND_DAYS = 14;
/** The agent gets 3,500 characters of a finding. */
const MAX_CHANGE_CHARS = 2_600;
/** The lines of the changelog that can change what funny does with Claude Code. */
const MATTERS =
  /\b(?:SDK|headless|hooks?|permission|sandbox|stream-json|MCP|subagents?|settings|deprecat\w*|remov\w*|breaking)\b/i;

export interface Release {
  version: string;
  changes: string[];
}

/** The versions of the changelog, newest first as it has them. */
export const releasesIn = (changelog: string): Release[] =>
  changelog
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const [version = '', ...lines] = section.split('\n');
      const changes = lines.flatMap((line) => (line.startsWith('- ') ? [line.slice(2)] : []));
      return { version: version.trim(), changes };
    });

/** The finding for a pinned version, when a newer one has been out for weeks. */
export function behindFinding(
  pinned: string,
  published: Readonly<Record<string, string>>,
  releases: readonly Release[],
  now: number,
): string | undefined {
  const isNewer = (version: string) =>
    /^[\d.]+$/.test(version) && Bun.semver.order(version, pinned) > 0;
  const newer = Object.keys(published).filter(isNewer).sort(Bun.semver.order);
  const [next] = newer;
  if (!next || Date.parse(published[next] ?? '') > daysAgo(BEHIND_DAYS, now)) return undefined;
  let left = MAX_CHANGE_CHARS;
  const changes = releases.flatMap(({ version, changes: all }) =>
    all.flatMap((change) => {
      if (!isNewer(version) || !MATTERS.test(change)) return [];
      const line = `${version}: ${change}`.slice(0, 200);
      left -= JSON.stringify(line).length + 1;
      return left >= 0 ? line : [];
    }),
  );
  return JSON.stringify({
    id: 'claude-code-behind',
    ...{ pinned, latest: newer.at(-1), newerVersions: newer.length },
    behindSince: dayOf(Date.parse(published[next] ?? '')),
    changes,
  });
}

/** The ids of the `Model` type in the SDK's declarations. */
export const modelsIn = (declarations: string): string[] =>
  [
    ...(/^export type Model = (.+);$/m.exec(declarations)?.[1] ?? '').matchAll(/'(claude-[^']+)'/g),
  ].map(([, id = '']) => id);

/** `claude-opus-5-6` as its family and its version; a dated id is the same model as the one without. */
function familyOf(id: string): { family: string; version: string } | undefined {
  const [, family, major, minor = '0'] =
    /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(id) ?? [];
  return family && major ? { family, version: `${major}.${minor}.0` } : undefined;
}

/** The newest model of each family, when the registry has none as new. */
export function newModelFindings(
  published: readonly string[],
  registered: readonly string[],
  releases: readonly Release[],
): string[] {
  const newestOf = (ids: readonly string[]) => {
    const newest = new Map<string, { id: string; version: string }>();
    for (const id of ids) {
      const model = familyOf(id);
      if (!model) continue;
      const known = newest.get(model.family);
      if (!known || Bun.semver.order(model.version, known.version) > 0) {
        newest.set(model.family, { id, version: model.version });
      }
    }
    return newest;
  };
  const ours = newestOf(registered);
  return [...newestOf(published)].flatMap(([family, { id, version }]) => {
    const known = ours.get(family);
    if (known && Bun.semver.order(known.version, version) >= 0) return [];
    const added = releases.find(({ changes }) =>
      changes.some((change) => change.startsWith('Added Claude') && change.includes(`\`${id}\``)),
    );
    const change = added?.changes.find((line) => line.includes(`\`${id}\``));
    return JSON.stringify({
      id: `new-model:${id}`,
      newestInRegistry: known?.id ?? null,
      addedInClaudeCode: added?.version ?? null,
      changelog: change?.slice(0, 400),
    });
  });
}

/** The ids and end dates of the SDK's `DEPRECATED_MODELS`. */
export const retiredIn = (source: string): Map<string, string> =>
  new Map(
    [...source.matchAll(/'(claude-[^']+)': '([^']+)'/g)].map(([, id = '', date = '']) => [
      id,
      date,
    ]),
  );

/** The models of the registry that have an end date. */
export const retiringFindings = (
  retired: ReadonlyMap<string, string>,
  registered: readonly string[],
): string[] =>
  registered.flatMap((id) => {
    const ends = retired.get(id.replace('[1m]', ''));
    return ends ? JSON.stringify({ id: `model-retires:${id}`, ends }) : [];
  });

async function read(url: string): Promise<string> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return answer.text();
}

if (import.meta.main) {
  const sdk = '@anthropic-ai/sdk';
  const [published, tags, changelog] = await Promise.all([
    read(`${REGISTRY}/@anthropic-ai/claude-code`),
    read(`${REGISTRY}/-/package/${sdk}/dist-tags`),
    read(CHANGELOG),
  ]);
  const { time }: { time: Record<string, string> } = JSON.parse(published);
  const { latest }: { latest: string } = JSON.parse(tags);
  const [declarations, deprecated] = await Promise.all([
    read(`${FILES}/${sdk}@${latest}/resources/messages/messages.d.ts`),
    read(`${FILES}/${sdk}@${latest}/internal/data/deprecated-models.mjs`),
  ]);
  const releases = releasesIn(changelog);
  const models = modelsIn(declarations);
  if (!time[pinnedVersion.pinned]) throw new Error('npm does not know the pinned Claude Code');
  if (!releases.some(({ version }) => version === pinnedVersion.pinned)) {
    throw new Error('the changelog does not have the pinned Claude Code');
  }
  if (models.length === 0) throw new Error(`${sdk} ${latest} names no model`);
  if (!deprecated.includes('DEPRECATED_MODELS')) throw new Error('no list of retired models');
  const registered = Object.values(MODEL_REGISTRY.claude).map(({ id }) => id);
  const behind = behindFinding(pinnedVersion.pinned, time, releases, Date.now());
  for (const finding of [
    ...(behind ? [behind] : []),
    ...newModelFindings(models, registered, releases),
    ...retiringFindings(retiredIn(deprecated), registered),
  ]) {
    console.log(finding);
  }
}
