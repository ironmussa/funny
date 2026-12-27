import type { ReactNode } from 'react';

import type { SettingId } from '@/components/settings/settings-index';
import { useSettingDimmed } from '@/components/settings/use-settings-filter';
import { cn } from '@/lib/utils';

interface RowProps {
  /** Id in the settings index (`settings-index.ts`); `null` = not indexed. */
  settingId: SettingId | null;
  title: string;
  description: string;
  children: ReactNode;
}

/**
 * Setting row: label/description on the left, control on the right, or under
 * them where both do not fit (a phone).
 */
export function ProjectSettingRow({ settingId, title, description, children }: RowProps) {
  const dimmed = useSettingDimmed(settingId);
  return (
    <div
      className={cn(
        'border-border/50 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-3.5 last:border-b-0',
        dimmed && 'opacity-50 transition-opacity',
      )}
      data-setting-id={settingId ?? undefined}
    >
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-foreground text-sm font-medium">{title}</p>
        <p className="text-muted-foreground mt-0.5 text-xs">{description}</p>
      </div>
      <div className="max-w-full shrink-0">{children}</div>
    </div>
  );
}

interface SegmentedControlProps<T extends string> {
  options: { value: T; label: string; icon?: ReactNode; testId?: string; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
}

/** Pill-style segmented control for picking one of a small enum. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: SegmentedControlProps<T>) {
  return (
    <div className="border-border bg-muted/30 flex rounded-md border p-0.5">
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          aria-pressed={value === opt.value}
          disabled={opt.disabled}
          data-testid={opt.testId}
          className={cn(
            'flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-sm transition-colors disabled:pointer-events-none disabled:opacity-50',
            value === opt.value
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {opt.icon}
          {opt.label}
        </button>
      ))}
    </div>
  );
}
