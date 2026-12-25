import { Skeleton } from '@/components/ui/skeleton';

const SIDEBAR_WIDTH_STORAGE_KEY = 'sidebar_width';
const DEFAULT_SIDEBAR_WIDTH = 240;

/** Read persisted sidebar width so the skeleton matches the real sidebar exactly. */
function getSidebarWidth(): number {
  try {
    const stored = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    return stored ? Number(stored) : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

/**
 * Renders a skeleton that mirrors the real app layout (toolbar over sidebar + main area).
 * Shown immediately while auth/data loads — no network dependencies.
 */
export function AppShellSkeleton() {
  const sidebarWidth = getSidebarWidth();
  return (
    <div
      className="bg-background flex h-[calc(100dvh-var(--titlebar-height))] flex-col overflow-hidden"
      data-testid="app-shell-skeleton"
    >
      {/* App toolbar — desktop only, as `AppToolbar` */}
      <div className="border-border bg-sidebar hidden h-10 shrink-0 items-center gap-1 border-b px-2 md:flex">
        <Skeleton className="size-6" />
        <Skeleton className="size-6" />
        <Skeleton className="size-6" />
        <Skeleton className="ml-auto size-6" />
      </div>
      <div className="flex min-h-0 flex-1">
        {/* Sidebar skeleton — desktop only, matching the real layout and persisted width. */}
        <div
          data-testid="app-shell-skeleton-sidebar"
          style={{ '--app-shell-sidebar-width': `${sidebarWidth}px` }}
          className="border-sidebar-border bg-sidebar hidden w-[var(--app-shell-sidebar-width)] shrink-0 flex-col border-r md:flex"
        >
          {/* Header — logo + action buttons */}
          <div className="flex items-center justify-between px-4 py-3">
            <Skeleton className="h-5 w-24" />
            <div className="flex gap-1">
              <Skeleton className="size-7" />
              <Skeleton className="size-7" />
            </div>
          </div>

          {/* "Threads" section */}
          <div className="px-4 pt-3 pb-2">
            <Skeleton className="h-3 w-16" />
          </div>
          <div className="space-y-1 px-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>

          {/* "Projects" section */}
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton corners="square" className="size-5" />
          </div>
          <div className="flex-1 space-y-1.5 px-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={`skeleton-${i}`} className="space-y-1">
                <Skeleton className="h-7 w-full" />
                <div className="space-y-1 pl-6">
                  <Skeleton className="h-6 w-4/5" />
                  <Skeleton className="h-6 w-3/5" />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Main content skeleton */}
        <div
          data-testid="app-shell-skeleton-content"
          className="bg-background flex min-w-0 flex-1 flex-col"
        >
          {/* Thread header */}
          <div className="border-border flex items-center gap-3 border-b px-4 py-3">
            <Skeleton className="h-5 w-48" />
          </div>
          {/* Message area */}
          <div className="flex-1 space-y-4 p-4">
            <Skeleton className="h-14 w-3/4" corners="lg" />
            <Skeleton className="h-10 w-1/2" corners="lg" />
            <Skeleton className="h-14 w-2/3" corners="lg" />
          </div>
          {/* Input area */}
          <div className="border-border border-t p-4">
            <Skeleton className="h-20 w-full" corners="lg" />
          </div>
        </div>
      </div>
    </div>
  );
}
