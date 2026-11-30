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
  // In a chip the avatar fills the chip's height less a 2px rim.
  const avatarSize = badge
    ? size === 'xs'
      ? 'h-3 w-3'
      : 'h-3.5 w-3.5'
    : size === 'xs'
      ? 'h-3.5 w-3.5'
      : 'h-4 w-4';
  const fallbackText = size === 'xs' ? 'text-4xs' : 'text-3xs';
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

  const url = avatarUrl ?? emailUrl;
  // Serve from the short-TTL blob cache so re-rendering many badges (e.g. the
  // commit graph) doesn't re-hit GitHub for the same image.
  const cachedUrl = useCachedAvatar(url);

  return (
    <span
      className={cn(
        badge
          ? [
              badgeVariants({ variant: 'subtle', size: 'xs' }),
              // The branch chip's shape: it shrinks and truncates, no border,
              // and the round avatar sits close to the pill's round end.
              'w-auto min-w-0 shrink justify-start border-0 pl-0.5',
              size === 'xs' ? 'h-[var(--author-chip-height)] text-2xs' : 'py-px text-xs',
            ]
          : 'flex min-w-0 items-center gap-1 truncate',
        className,
      )}
      style={
        badge && size === 'xs'
          ? { '--author-chip-height': `${BRANCH_CHIP_HEIGHT_PX}px` }
          : undefined
      }
      data-testid="author-badge"
      data-variant={variant}
    >
      <Avatar className={cn(avatarSize, 'shrink-0')}>
        {cachedUrl && <AvatarImage src={cachedUrl} alt={name} />}
        <AvatarFallback name={name}>
          <span className={fallbackText}>{name.charAt(0).toUpperCase()}</span>
        </AvatarFallback>
      </Avatar>
      <span className="truncate">{children ?? name}</span>
    </span>
  );
}
