/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * Reads `.funny/scorers/<slug>/scorer.md` files from the repository's default
 * branch and returns both valid parsed scorers and invalid entries with
 * actionable errors (openspec factory-definition-and-measurement, task 5.3).
 */

import type { FactoryScorerDefinition } from '@funny/shared/contracts/factory-scorers';

import { findDuplicateScorerNames, parseScorerMarkdown } from './parse-scorer.js';

export interface RepoScorerFile {
  path: string;
  content: string;
  commit: string | null;
}

export interface RepoScorerReader {
  /** Return every `.funny/scorers/<slug>/scorer.md` file on the default branch. */
  readScorerFiles(): Promise<RepoScorerFile[]>;
}

export interface LoadedRepoScorer {
  path: string;
  commit: string | null;
  scorer: FactoryScorerDefinition;
}

export interface InvalidRepoScorer {
  path: string;
  errors: string[];
}

export interface LoadedRepoScorersResult {
  valid: LoadedRepoScorer[];
  invalid: InvalidRepoScorer[];
}

function slugFromPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : path;
}

export async function loadRepoScorers(reader: RepoScorerReader): Promise<LoadedRepoScorersResult> {
  const files = await reader.readScorerFiles();
  const parsedValid: LoadedRepoScorer[] = [];
  const invalid: InvalidRepoScorer[] = [];

  for (const file of files) {
    const parsed = parseScorerMarkdown(slugFromPath(file.path), file.content);
    if (parsed.ok) {
      parsedValid.push({ path: file.path, commit: file.commit, scorer: parsed.value });
    } else {
      invalid.push({ path: file.path, errors: parsed.errors });
    }
  }

  const duplicates = findDuplicateScorerNames(parsedValid.map((item) => item.scorer));
  if (duplicates.length === 0) {
    return { valid: parsedValid, invalid };
  }

  const dupSet = new Set(duplicates);
  const valid: LoadedRepoScorer[] = [];
  for (const item of parsedValid) {
    if (dupSet.has(item.scorer.name)) {
      invalid.push({
        path: item.path,
        errors: [`Duplicate scorer name "${item.scorer.name}"`],
      });
    } else {
      valid.push(item);
    }
  }
  return { valid, invalid };
}
