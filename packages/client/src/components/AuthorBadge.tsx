import { useEffect, useState, type ReactNode } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { badgeVariants } from '@/components/ui/badge';
import { authorAvatarUrl } from '@/lib/author-avatar';
import { useCachedAvatar } from '@/lib/avatar-cache';
import { cn } from '@/lib/utils';

const emailUrlCache = new Map<string, string>();

type Size = 'xs' | 'sm';

export interface AuthorBadgeProps {
  name: string;
  avatarUrl?: string | null;
  email?: string | null;
  size?: Size;
  /**
   * `badge` (default): a quiet pill with the avatar inside, the same chip as
   * the issue and PR chips beside it (`GitStatBadge`), for a user in a row's
   * metadata or a sentence.
   * `plain`: avatar and name with no chip, for a comment's header.
   */
  variant?: 'badge' | 'plain';
  /**
   * The user's GitHub login: the badge links to their GitHub profile (a new
   * tab). Pass it wherever the name is a GitHub user; leave it out for a git
   * author, who has no profile.
   */
  githubLogin?: string | null;
  className?: string;
  children?: ReactNode;
  'data-testid'?: string;
}

/** The author's avatar, or the first letter of the name while there is no image. */
function AuthorAvatar({
  badge,
  size,
  name,
  url,
}: {
  badge: boolean;
  size: Size;
  name: string;
  url: string | null | undefined;
}) {
  const xs = size === 'xs';
  // In a chip the avatar fills the chip's height less a 2px rim.
  const chipSize = xs ? 'size-[calc(var(--chip-height,16px)-4px)]' : 'h-3.5 w-3.5';
  const plainSize = xs ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const avatarSize = badge ? chipSize : plainSize;
  const fallbackText = xs ? 'text-4xs' : 'text-3xs';
  return (
    <Avatar className={cn(avatarSize, 'shrink-0')}>
      {url && <AvatarImage src={url} alt={name} />}
      <AvatarFallback name={name}>
        <span className={fallbackText}>{name.charAt(0).toUpperCase()}</span>
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * The chip per size. `xs` is the chip of the issue, PR and git stat chips beside
 * it in a row (`GitStatBadge`: the `chip` badge at `stat-group` size), so a
 * row's chips share one height, fill and text size.
 */
const BADGE_SIZE_CLASSES: Record<Size, string> = {
  xs: badgeVariants({ variant: 'chip', size: 'stat-group' }),
  sm: cn(badgeVariants({ variant: 'chip', size: 'xs' }), 'py-px'),
};

/** The classes of the badge's root: the chip, or the bare avatar-and-name row. */
function authorBadgeClasses(badge: boolean, size: Size) {
  if (!badge) return 'flex min-w-0 items-center gap-1 truncate';
  return [
    BADGE_SIZE_CLASSES[size],
    // Muted text like the issue chip; it shrinks and truncates the name, and
    // the round avatar sits close to the pill's round end.
    'text-muted-foreground w-auto min-w-0 shrink justify-start pl-0.5',
  ];
}

/**
 * The avatar resolved from the author's email, when no avatar URL was given.
 * Resolved once per email (module cache), so many badges of one author ask once.
 */
function useEmailAvatarUrl(email: string | null | undefined, avatarUrl: string | null | undefined) {
  const [emailUrl, setEmailUrl] = useState<string | null>(() =>
    email ? (emailUrlCache.get(email) ?? null) : null,
  );

  useEffect(() => {
    if (!email || avatarUrl || emailUrlCache.has(email)) return;
    let cancelled = false;
    authorAvatarUrl(email).then((resolved) => {
      if (cancelled || !resolved) return;
      emailUrlCache.set(email, resolved);
      setEmailUrl(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [email, avatarUrl]);

  return emailUrl;
}

export function AuthorBadge({
  name,
  avatarUrl,
  email,
  size = 'xs',
  variant = 'badge',
  githubLogin,
  className,
  children,
  'data-testid': testId = 'author-badge',
}: AuthorBadgeProps) {
  const badge = variant === 'badge';
  const emailUrl = useEmailAvatarUrl(email, avatarUrl);
  const url = avatarUrl ?? emailUrl;
  // Serve from the short-TTL blob cache so re-rendering many badges (e.g. the
  // commit graph) doesn't re-hit GitHub for the same image.
  const cachedUrl = useCachedAvatar(url);

  const href = githubLogin ? githubProfileUrl(githubLogin) : undefined;
  const rootProps = {
    className: cn(
      authorBadgeClasses(badge, size),
      href && 'hover:text-foreground cursor-pointer hover:underline',
      className,
    ),
    'data-testid': testId,
    'data-variant': variant,
  };
  const content = (
    <>
      <AuthorAvatar badge={badge} size={size} name={name} url={cachedUrl} />
      <span className="truncate">{children ?? name}</span>
    </>
  );

  if (href) {
    return (
      <a
        {...rootProps}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        // A badge inside a clickable row opens the link, not the row.
        onClick={(event) => event.stopPropagation()}
      >
        {content}
      </a>
    );
  }
  return <span {...rootProps}>{content}</span>;
}

/** The GitHub profile URL of a login; a bot (`name[bot]`) links to its app page. */
export function githubProfileUrl(login: string): string {
  const bot = /^(.+)\[bot\]$/.exec(login);
  if (bot) return `https://github.com/apps/${encodeURIComponent(bot[1])}`;
  return `https://github.com/${encodeURIComponent(login)}`;
}
