import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { detectLanguageFromContent } from '@/hooks/use-highlight';
import { createAnsiConverter, hasAnsi } from '@/lib/ansi-to-html';

import { HighlightedCode } from './HighlightedCode';
import { isSearchCommand, parseSearchOutput, type SearchOutputBlock } from './search-output';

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

/**
 * The language of a finished output the command did not name, guessed from
 * its content (VS Code's language detection model); null while it is being
 * guessed or when the guess is not confident.
 */
function useDetectedLanguage(text: string | null): string | null {
  const [detected, setDetected] = useState<{ text: string; language: string } | null>(null);
  useEffect(() => {
    if (!text) return;
    let cancelled = false;
    void detectLanguageFromContent(text).then((language) => {
      if (!cancelled) setDetected({ text, language });
    });
    return () => {
      cancelled = true;
    };
  }, [text]);
  if (!text || detected?.text !== text || detected.language === 'plaintext') return null;
  return detected.language;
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

/** How a command's output is shown: ANSI colors, search matches, or highlighted code. */
type OutputView =
  | { kind: 'ansi'; html: string }
  | { kind: 'search'; blocks: SearchOutputBlock[] }
  | { kind: 'code'; language: string | null };

function useOutputView(command: string, output: string | undefined, running: boolean): OutputView {
  // Security M6: `createAnsiConverter` enforces escapeXML regardless of caller.
  const ansiConverter = useMemo(
    () => createAnsiConverter({ fg: '#a1a1aa', bg: 'transparent', newline: false }),
    [],
  );
  const view = useMemo((): OutputView | null => {
    if (!output) return null;
    if (hasAnsi(output)) return { kind: 'ansi', html: ansiConverter.toHtml(output) };
    const blocks = isSearchCommand(command) ? parseSearchOutput(output) : null;
    if (blocks) return { kind: 'search', blocks };
    const language = detectOutputLang(command);
    return language ? { kind: 'code', language } : null;
  }, [ansiConverter, command, output]);
  // Guess only once the output is complete: a streaming output changes every chunk.
  const contentLang = useDetectedLanguage(!view && !running ? (output ?? null) : null);
  return view ?? { kind: 'code', language: contentLang };
}

function OutputBody({ output, view }: { output: string; view: OutputView }) {
  if (view.kind === 'ansi') {
    return <pre className={OUTPUT_PRE} dangerouslySetInnerHTML={{ __html: view.html }} />;
  }
  if (view.kind === 'search') return <SearchResults blocks={view.blocks} />;
  return (
    <HighlightedCode code={output} language={view.language} className="text-muted-foreground" />
  );
}

/**
 * A shell command highlighted as bash, and its output: ANSI colors when the
 * output has them, otherwise highlighted in the language the command implies
 * (`git diff` → diff, `cat x.ts` → typescript), otherwise in the language its
 * content looks like once the command has finished, otherwise plain.
 */
export function CommandOutput({
  command,
  output,
  running = false,
}: {
  command: string;
  output?: string;
  /** The command is still in progress: no output yet means waiting, not none. */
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

      <div className="px-3">
        <div className={SECTION_LABEL}>{t('tools.output')}</div>
        {output ? (
          <div className={BOX}>
            <OutputBody output={output} view={view} />
          </div>
        ) : running ? (
          <div
            data-testid="command-output-waiting"
            className="text-muted-foreground/50 flex items-center gap-2 py-1 text-sm italic"
          >
            <Loader2 className="icon-xs shrink-0 animate-spin" />
            {t('tools.waitingForOutput')}
          </div>
        ) : (
          <div
            data-testid="command-output-none"
            className="text-muted-foreground/50 py-1 text-sm italic"
          >
            {t('tools.noOutput')}
          </div>
        )}
      </div>
    </div>
  );
}
