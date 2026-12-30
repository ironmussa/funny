import {
  capitalizesTitle,
  parseThreadTitleForDisplay,
  type ThreadTitlePart,
} from '@funny/shared/thread-title';
import { Paperclip } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { BOARD_CARD_TITLE_CLASS } from '@/components/board/BoardCard';
import { LinearIssueBadge } from '@/components/LinearIssueBadge';
import { PRBadge } from '@/components/PRBadge';
import { ROW_TITLE } from '@/components/sidebar/row-parts';
import { CommandLineChip, SkillChip, type ChipSize } from '@/components/ui/chip';
import { HighlightText } from '@/components/ui/highlight-text';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ReferencedItem } from '@/lib/parse-referenced-files';
import { cn } from '@/lib/utils';

interface TitleLook {
  /** The title's text. Without a font here it takes the one around it. */
  text: string;
  root?: string;
  /** Wraps over lines (the text's class clamps it) instead of being cut in one. */
  multiline?: boolean;
  chipSize: ChipSize;
  referenceSize: 'xs' | 'xxs';
  /** Issue and PR chips are links. Off inside a button, a link or a menu item. */
  links: boolean;
}

/** Where a title is shown, and all that changes with it. A new place takes one of these. */
const LOOKS = {
  /** A row of any list of threads. */
  row: { text: ROW_TITLE, chipSize: 'xxs', referenceSize: 'xxs', links: true },
  /** A board's card. */
  card: {
    text: BOARD_CARD_TITLE_CLASS,
    root: 'flex-1',
    multiline: true,
    chipSize: 'xs',
    referenceSize: 'xxs',
    links: true,
  },
  /** The open thread's header, in the header's font. */
  header: { text: '', root: 'max-w-full', chipSize: 'sm', referenceSize: 'xs', links: true },
  /** Inside a button, a link or a menu item, in its font. */
  inline: { text: '', chipSize: 'xxs', referenceSize: 'xxs', links: false },
  /** The first line of a thread's hover card: whole, in a row's font and size, in the card's color. */
  popover: {
    text: 'line-clamp-4 break-words font-[family-name:var(--font-reading,var(--font-sans))] text-sm leading-tight',
    multiline: true,
    chipSize: 'xxs',
    referenceSize: 'xxs',
    links: true,
  },
  /** The title of a toast about the thread: whole, but one line on a phone until a tap opens it. */
  toast: {
    text: 'line-clamp-4 break-words in-data-[open=false]:block in-data-[open=false]:truncate',
    multiline: true,
    chipSize: 'xxs',
    referenceSize: 'xxs',
    links: false,
  },
} satisfies Record<string, TitleLook>;

interface ThreadTitleProps {
  /** The thread, or what is known of it. A PR in its title opens in funny when it has a project. */
  thread: { title?: string | null; projectId?: string | null };
  variant?: keyof typeof LOOKS;
  /** Search query to highlight in the title. */
  search?: string;
  /** Shown when there is no title. */
  fallback?: string;
}

/**
 * A thread's title, the one way every list, card, header and menu draws it: a
 * leading command, Linear issues and PRs as chips, the attached files as a
 * count, the first letter in upper case. The caller says where it is
 * (`variant`), never how it looks: there is no class or size to pass. Where
 * only a string fits (tooltip, toast, dialog text, aria-label), use
 * `threadDisplayTitle`.
 */
export function ThreadTitle({ thread, variant = 'row', search, fallback = '' }: ThreadTitleProps) {
  const title = thread.title || fallback;
  const { attachedFiles, leadingCommand, titleParts, visibleText } = useMemo(
    () => parseThreadTitleForDisplay(title),
    [title],
  );
  const look: TitleLook = LOOKS[variant];
  const capitalizes = capitalizesTitle(visibleText);
  const firstText = titleParts.findIndex((part) => part.kind === 'text');

  // Spans only: a title also goes inside a heading, a button or a link.
  return (
    <span
      className={cn(
        'flex min-w-0 gap-1.5',
        look.multiline ? 'items-start' : 'items-center',
        look.root,
      )}
    >
      {leadingCommand.kind === 'slash' && leadingCommand.command && (
        <SkillChip
          name={leadingCommand.command}
          size={look.chipSize}
          className="mx-0 shrink-0"
          data-testid="thread-title-slash-command"
        />
      )}
      {leadingCommand.kind === 'shell' && leadingCommand.command && (
        <CommandLineChip
          command={leadingCommand.command}
          size={look.chipSize}
          className="mx-0 min-w-0"
          data-testid="thread-title-command-line"
        />
      )}
      {leadingCommand.kind !== 'shell' && titleParts.length > 0 && (
        <span
          className={cn(
            'flex min-w-0 flex-1 gap-1.5',
            look.multiline ? 'flex-wrap items-start' : 'items-center overflow-clip-ring',
          )}
        >
          {titleParts.map((part, index) => (
            <TitlePart
              key={part.id}
              part={part}
              look={look}
              search={search}
              capitalize={capitalizes && index === firstText}
              projectId={thread.projectId || undefined}
            />
          ))}
        </span>
      )}
      <AttachmentsCount files={attachedFiles} className={look.multiline ? 'mt-0.5' : undefined} />
    </span>
  );
}

function TitlePart({
  part,
  look,
  search,
  capitalize,
  projectId,
}: {
  part: ThreadTitlePart;
  look: TitleLook;
  search?: string;
  capitalize: boolean;
  projectId?: string;
}) {
  if (part.kind === 'linearIssue') {
    return (
      <LinearIssueBadge
        issueKey={part.reference.issueKey}
        issueUrl={look.links ? part.reference.url : undefined}
        size={look.referenceSize}
        data-testid="thread-title-linear-issue"
      />
    );
  }

  if (part.kind === 'githubPullRequest') {
    return (
      <PRBadge
        prNumber={part.reference.prNumber}
        prUrl={look.links ? part.reference.url : undefined}
        projectId={look.links ? projectId : undefined}
        data-testid="thread-title-github-pr"
      />
    );
  }

  return (
    <span
      className={cn(
        'min-w-0',
        !look.multiline && 'truncate',
        look.text,
        capitalize && 'first-letter:uppercase',
      )}
    >
      {search ? <HighlightText text={part.text} query={search} /> : part.text}
    </span>
  );
}

/** A paperclip and the number of attached files, whose names are in the tooltip. */
function AttachmentsCount({ files, className }: { files: ReferencedItem[]; className?: string }) {
  const { t } = useTranslation();
  if (files.length === 0) return null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="thread-title-attachments"
          className={cn(
            'inline-flex shrink-0 items-center gap-0.5 text-muted-foreground',
            className,
          )}
        >
          <Paperclip className="icon-xs" />
          <span className="text-2xs leading-none">{files.length}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs">
        <div className="font-medium">
          {t('thread.attachments', {
            defaultValue: '{{count}} attached files',
            count: files.length,
          })}
        </div>
        <ul className="mt-1 space-y-0.5">
          {files.map((f) => (
            <li key={f.path} className="truncate font-mono">
              {f.path}
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}
