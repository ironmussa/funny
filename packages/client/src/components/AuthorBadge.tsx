import { useEffect, useState, type ReactNode } from 'react';

import { BRANCH_CHIP_HEIGHT_PX } from '@/components/BranchBadge';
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
   * `badge` (default): a quiet pill (the shadcn badge, `subtle`) with the
   * avatar inside, the same chip as a branch (`BranchBadge`) at that size,
   * for a user in a row's metadata or a sentence.
   * `plain`: avatar and name with no chip, for a comment's header.
   */
  variant?: 'badge' | 'plain';
  className?: string;
  children?: ReactNode;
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
  const chipSize = xs ? 'h-3 w-3' : 'h-3.5 w-3.5';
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

/** Height and text size of the chip, per size. */
const BADGE_SIZE_CLASSES: Record<Size, string> = {
  xs: 'h-[var(--author-chip-height)] text-2xs',
  sm: 'py-px text-xs',
};

/** The classes of the badge's root: the chip, or the bare avatar-and-name row. */
function authorBadgeClasses(badge: boolean, size: Size) {
  if (!badge) return 'flex min-w-0 items-center gap-1 truncate';
  return [
    badgeVariants({ variant: 'subtle', size: 'xs' }),
    // The branch chip's shape: it shrinks and truncates, no border,
    // and the round avatar sits close to the pill's round end.
    'w-auto min-w-0 shrink justify-start border-0 pl-0.5',
    BADGE_SIZE_CLASSES[size],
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
  className,
  children,
}: AuthorBadgeProps) {
  const badge = variant === 'badge';
  const emailUrl = useEmailAvatarUrl(email, avatarUrl);
  const url = avatarUrl ?? emailUrl;
  // Serve from the short-TTL blob cache so re-rendering many badges (e.g. the
  // commit graph) doesn't re-hit GitHub for the same image.
  const cachedUrl = useCachedAvatar(url);
  const chipHeight = badge && size === 'xs';

  return (
    <span
      className={cn(authorBadgeClasses(badge, size), className)}
      style={chipHeight ? { '--author-chip-height': `${BRANCH_CHIP_HEIGHT_PX}px` } : undefined}
      data-testid="author-badge"
      data-variant={variant}
    >
      <AuthorAvatar badge={badge} size={size} name={name} url={cachedUrl} />
      <span className="truncate">{children ?? name}</span>
    </span>
  );
}
