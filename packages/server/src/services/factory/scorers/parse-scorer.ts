/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Parses `.funny/scorers/<slug>/scorer.md` frontmatter + rubric body and
 * validates a scoring role's answer against the scorer's declared labels
 * (openspec factory-definition-and-measurement, D5).
 */

import {
  factoryScorerFrontmatterSchema,
  type FactoryScorerDefinition,
} from '@funny/shared/contracts/factory-scorers';
import { parse as parseYaml } from 'yaml';

export type ParsedScorerResult =
  | { ok: true; value: FactoryScorerDefinition }
  | { ok: false; errors: string[] };

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseScorerMarkdown(slug: string, content: string): ParsedScorerResult {
  const normalized = content.replace(/\r\n/g, '\n');
  const match = FRONTMATTER_RE.exec(normalized);
  if (!match) {
    return {
      ok: false,
      errors: [`Scorer "${slug}" is missing YAML frontmatter delimited by ---`],
    };
  }

  let rawFrontmatter: unknown;
  try {
    rawFrontmatter = parseYaml(match[1]!);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, errors: [`Invalid YAML frontmatter in scorer "${slug}": ${message}`] };
  }

  const parsed = factoryScorerFrontmatterSchema.safeParse(rawFrontmatter);
  const errors: string[] = [];
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      errors.push(`${path}${issue.message}`);
    }
  }

  const rubric = match[2]!.trim();
  if (rubric.length === 0) {
    errors.push(`Scorer "${slug}" must have a non-empty rubric body`);
  }

  if (errors.length > 0 || !parsed.success) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      ...parsed.data,
      slug,
      rubric,
    },
  };
}

/** Return duplicate scorer names across a set of parsed scorers. */
export function findDuplicateScorerNames(scorers: readonly FactoryScorerDefinition[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const scorer of scorers) {
    if (seen.has(scorer.name)) duplicates.add(scorer.name);
    seen.add(scorer.name);
  }
  return [...duplicates];
}

export type GradedAnswerResult =
  | { ok: true; label: string; score: number; passed: boolean; rationale: string }
  | { ok: false; reason: string };

/** Validate a scoring role's answer strictly against the scorer's declared label set. */
export function gradeScorerAnswer(
  scorer: FactoryScorerDefinition,
  answer: { label: string; rationale?: string },
): GradedAnswerResult {
  const found = scorer.labels.find((item) => item.value === answer.label);
  if (!found) {
    return {
      ok: false,
      reason: `Undeclared label "${answer.label}" (expected one of: ${scorer.labels.map((l) => l.value).join(', ')})`,
    };
  }
  return {
    ok: true,
    label: found.value,
    score: found.score,
    passed: found.score >= scorer.passing_score,
    rationale: (answer.rationale ?? '').trim().slice(0, 1000),
  };
}
