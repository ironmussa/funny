import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { createAnsiConverter, hasAnsi } from '@/lib/ansi-to-html';

import type { CallField } from './call-details';
import { CallFields } from './CallFields';
import { parseCommandChain } from './command-parts';
import { HighlightedCode } from './HighlightedCode';
import type { OutputSegment } from './output-segments';
import { isSearchCommand, parseSearchOutput, type SearchOutputBlock } from './search-output';
import { TruncatedOutputNotice } from './truncated-output';
import { prettyJsonText, useDetectedLanguage, useOutputSegments } from './use-detected-language';

/**
 * Pick a syntax-highlighting language for command output based on the command
 * itself. Conservative: returns null when we can't be confident, so we don't
 * mis-tokenize plain text.
 */
function detectOutputLang(command: string): string | null {
  const cmd = command.trim();
  if (/(^|[\s;&|])(bunx\s+)?tsc(\s|$)/.test(cmd)) return 'typescript';
  if (/(^|[\s;&|])bun\s+--check(\s|$)/.test(cmd)) return 'typescript';
  if (/(^|[\s;&|])git\s+(diff|show|log\s+-p|format-patch)(\s|$)/.test(cmd)) return 'diff';
  if (/(^|[\s;&|])(diff|patch)(\s|$)/.test(cmd)) return 'diff';
  if (/(^|[\s;&|])jq(\s|$)/.test(cmd)) return 'json';
  const catMatch = cmd.match(
    /(?:^|[\s;&|])(?:cat|head|tail|less|more|bat|sed|awk|nl|Get-Content|gc|type)\s+[^|;&]*?\.([a-zA-Z0-9]+)(?:\s|$|[|;&])/,
  );
  return catMatch ? catMatch[1].toLowerCase() : null;
}

const SECTION_LABEL = 'text-muted-foreground mb-1 text-xs font-semibold uppercase';
const BOX = 'border-border/40 bg-background/80 overflow-x-auto rounded border px-2.5 py-1.5';
const MATCH_ROW = 'grid grid-cols-[auto_1fr] gap-x-2 font-mono text-xs leading-relaxed';

/** `rg` / `grep` output grouped by file: the path, then each line number and text. */
function SearchResults({ blocks }: { blocks: SearchOutputBlock[] }) {
  return (
    <div className="space-y-1.5" data-testid="command-output-search">
      {blocks.map((block, i) => {
        if (block.kind === 'note') {
          return (
            <div key={i} className="text-muted-foreground/60 font-mono text-xs italic">
              {block.text}
            </div>
          );
        }
        return (
          <div key={i}>
            {block.kind === 'file' && (
              <div className="text-foreground font-mono text-xs font-medium break-all">
                {block.path}
              </div>
            )}
            {block.matches.map((match, j) => (
              <div key={j} className={MATCH_ROW}>
                <span className="text-muted-foreground/60 min-w-[3ch] text-right tabular-nums">
                  {match.line}
                </span>
                <span className="text-muted-foreground break-all whitespace-pre-wrap">
                  {match.text}
                </span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

const OUTPUT_PRE =
  'text-muted-foreground font-mono text-xs leading-relaxed break-words whitespace-pre-wrap';

/** How a command's output is shown: ANSI colors, search matches, highlighted code, or a mix. */
type OutputView =
  | { kind: 'ansi'; html: string }
  | { kind: 'search'; blocks: SearchOutputBlock[] }
  | { kind: 'code'; language: string | null; code?: string }
  | { kind: 'segments'; segments: OutputSegment[] };

/**
 * The language the only `command` that prints implies, or a finished JSON output
 * (`gh … --json`, `curl` of an API), told by parsing; null when neither says it.
 */
function knownCodeView(
  command: string | null,
  output: string,
  running: boolean,
): OutputView | null {
  const language = command && detectOutputLang(command);
  if (language) return { kind: 'code', language };
  const json = running ? null : prettyJsonText(output);
  return json ? { kind: 'code', language: 'json', code: json } : null;
}

function useOutputView(command: string, output: string | undefined, running: boolean): OutputView {
  // Security M6: `createAnsiConverter` enforces escapeXML regardless of caller.
  const ansiConverter = useMemo(
    () => createAnsiConverter({ fg: '#a1a1aa', bg: 'transparent', newline: false }),
    [],
  );
  const chain = useMemo(() => parseCommandChain(command), [command]);
  // `cd x && cat y` prints one output; `cat x; cat y` prints two, one after the other.
  const mixed = (chain?.printing.length ?? 0) > 1;
  const view = useMemo((): OutputView | null => {
    if (!output) return null;
    if (hasAnsi(output)) return { kind: 'ansi', html: ansiConverter.toHtml(output) };
    const blocks = isSearchCommand(command) ? parseSearchOutput(output) : null;
    if (blocks) return { kind: 'search', blocks };
    return knownCodeView(mixed ? null : (chain?.printing[0] ?? command), output, running);
  }, [ansiConverter, chain, command, mixed, output, running]);
  // Guess only once the output is complete: a streaming output changes every chunk.
  const unknown = !view && !running ? (output ?? null) : null;
  const segments = useOutputSegments(mixed ? chain : null, unknown);
  const contentLang = useDetectedLanguage(mixed ? null : unknown);
  if (segments) return { kind: 'segments', segments };
  return view ?? { kind: 'code', language: contentLang };
}

function OutputBody({ output, view }: { output: string; view: OutputView }) {
  if (view.kind === 'ansi') {
    return <pre className={OUTPUT_PRE} dangerouslySetInnerHTML={{ __html: view.html }} />;
  }
  if (view.kind === 'search') return <SearchResults blocks={view.blocks} />;
  if (view.kind === 'segments') {
    return view.segments.map((segment, i) => (
      <HighlightedCode
        key={i}
        code={segment.text}
        language={segment.language}
        className="text-muted-foreground"
      />
    ));
  }
  return (
    <HighlightedCode
      code={view.code ?? output}
      language={view.language}
      className="text-muted-foreground"
    />
  );
}

/**
 * A shell command highlighted as bash, and its output: ANSI colors when the
 * output has them, otherwise highlighted in the language the command implies
 * (`git diff` → diff, `cat x.ts` → typescript), otherwise in the language its
 * content looks like once the command has finished, otherwise plain. The output
 * of several chained commands is split, and each part gets its own language.
 */
export function CommandOutput({
  command,
  fields,
  output,
  running = false,
}: {
  command: string;
  /** What the call carries besides its command, shown between it and the output. */
  fields?: CallField[];
  output?: string;
  /** The command is still in progress: no output yet is not "no output". */
  running?: boolean;
}) {
  const { t } = useTranslation();
  const view = useOutputView(command, output, running);

  return (
    <div className="space-y-2 py-2">
      <div className="px-3">
        <div className={SECTION_LABEL}>{t('tools.input')}</div>
        <div className={BOX}>
          <HighlightedCode code={command} language="bash" className="text-foreground" />
        </div>
      </div>

      {fields && <CallFields fields={fields} />}

      {/* Running without output yet: the card's header spins, nothing to show here. */}
      {(output || !running) && (
        <div className="px-3">
          <div className={SECTION_LABEL}>{t('tools.output')}</div>
          {output ? (
            <>
              <div className={BOX}>
                <OutputBody output={output} view={view} />
              </div>
              <TruncatedOutputNotice />
            </>
          ) : (
            <div
              data-testid="command-output-none"
              className="text-muted-foreground/50 py-1 text-sm italic"
            >
              {t('tools.noOutput')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
