import {
  automationIssueAnswer,
  type AutomationIssueAnswer,
} from '@funny/shared/contracts/automations';
import {
  factoryReviewResultSchema,
  type FactoryReviewResult,
} from '@funny/shared/contracts/factory';
import { parseStoredJson } from '@funny/shared/json-validation';
import { closeLastJsonFence } from '@funny/shared/lib/json-fence';

import { factoryAnswerOf, type FactoryAnswer } from './factory-answers';
import { fenceBareJsonBlocks, jsonCodeFence, prettyJsonFence } from './pretty-json';

/** A static HTML portion, or an island that must keep the existing React UI. */
export type SatteriMarkdownSegment =
  | { type: 'html'; markdown: string }
  | { type: 'image'; src: string; alt: string; title?: string }
  | { type: 'nested-markdown'; markdown: string }
  | { type: 'visualizer'; language: string; source: string }
  | { type: 'issue-answer'; answer: AutomationIssueAnswer }
  | { type: 'review-answer'; answer: FactoryReviewResult }
  | { type: 'factory-answer'; answer: FactoryAnswer };

const MARKDOWN_FENCE_LANGUAGES = new Set(['markdown', 'md']);
const FENCE_RE = /^```([^\n`]*)\n([\s\S]*?)^```\s*$/gm;
const STANDALONE_IMAGE_RE = /^\s*!\[([^\]]*)\]\((<[^>]+>|[^\s)]+)(?:\s+["']([^"']*)["'])?\)\s*$/gm;

function appendHtmlWithImageIslands(output: SatteriMarkdownSegment[], markdown: string): void {
  let cursor = 0;
  for (const match of markdown.matchAll(STANDALONE_IMAGE_RE)) {
    const index = match.index ?? 0;
    const before = markdown.slice(cursor, index);
    if (before) output.push({ type: 'html', markdown: before });

    const rawSrc = match[2] ?? '';
    const src = rawSrc.startsWith('<') && rawSrc.endsWith('>') ? rawSrc.slice(1, -1) : rawSrc;
    if (src) {
      output.push({ type: 'image', alt: match[1] ?? '', src, title: match[3] || undefined });
    }
    cursor = index + match[0].length;
  }

  const rest = markdown.slice(cursor);
  if (rest) output.push({ type: 'html', markdown: rest });
}

/** The issues an automation's agent proposes in a json block, or null for any other block. */
function issueAnswerOf(language: string, source: string): AutomationIssueAnswer | null {
  if (language !== 'json' || !/"(?:findings|finding)"/.test(source)) return null;
  const parsed = parseStoredJson(automationIssueAnswer, source, 'issue answer');
  if (!parsed.ok) return null;
  const { issues, dismissed } = parsed.value;
  return issues.length + dismissed.length > 0 ? parsed.value : null;
}

/** The verdict a factory reviewer ends with in a json block, or null for any other block. */
function reviewAnswerOf(language: string, source: string): FactoryReviewResult | null {
  if (language !== 'json' || !/"verdict"/.test(source)) return null;
  const parsed = parseStoredJson(factoryReviewResultSchema, source, 'review answer');
  return parsed.ok ? parsed.value : null;
}

/** The json block an agent of funny's own answers with, as the card that shows it. */
function answerSegmentOf(language: string, source: string): SatteriMarkdownSegment | null {
  const review = reviewAnswerOf(language, source);
  if (review) return { type: 'review-answer', answer: review };
  const issues = issueAnswerOf(language, source);
  if (issues) return { type: 'issue-answer', answer: issues };
  const answer = language === 'json' ? factoryAnswerOf(source) : null;
  return answer && { type: 'factory-answer', answer };
}

/**
 * Preserves the few markdown constructs that are interactive React today.
 * Plain prose remains in the Sätteri HTML path; fenced visualizers, nested
 * markdown and standalone images become small islands with their established
 * components.
 */
export function splitSatteriMarkdownSegments(
  message: string,
  isVisualizerLanguage: (language: string) => boolean,
): SatteriMarkdownSegment[] {
  const markdown = closeLastJsonFence(message);
  const output: SatteriMarkdownSegment[] = [];
  let cursor = 0;

  for (const match of markdown.matchAll(FENCE_RE)) {
    const index = match.index ?? 0;
    appendHtmlWithImageIslands(output, fenceBareJsonBlocks(markdown.slice(cursor, index)));

    const language = (match[1] ?? '').trim().toLowerCase();
    const source = match[2] ?? '';
    const answer = answerSegmentOf(language, source);
    if (MARKDOWN_FENCE_LANGUAGES.has(language)) {
      output.push({ type: 'nested-markdown', markdown: source });
    } else if (language && isVisualizerLanguage(language)) {
      output.push({ type: 'visualizer', language, source });
    } else if (answer) {
      output.push(answer);
    } else {
      const pretty = prettyJsonFence(language, source);
      // Keep what the closing-fence match swallowed after the ``` (its newline).
      const trailing = /\s*$/.exec(match[0])?.[0] ?? '';
      appendHtmlWithImageIslands(output, pretty ? `${jsonCodeFence(pretty)}${trailing}` : match[0]);
    }
    cursor = index + match[0].length;
  }

  appendHtmlWithImageIslands(output, fenceBareJsonBlocks(markdown.slice(cursor)));
  return output.length > 0 ? output : [{ type: 'html', markdown }];
}
