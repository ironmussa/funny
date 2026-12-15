import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';

import { pathFromSearch } from './path-from-search';

interface FolderSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Enter on a typed absolute path (`/mnt/…`, `C:\…`): open that folder. */
  onOpenPath: (path: string) => void;
}

/** The folder picker's filter box; Enter on an absolute path opens that folder. */
export function FolderSearchInput({ value, onChange, onOpenPath }: FolderSearchInputProps) {
  const { t } = useTranslation();
  return (
    <div className="border-border border-b px-4 py-2">
      <div className="relative">
        <Search className="icon-xs text-muted-foreground absolute top-1/2 left-2 -translate-y-1/2" />
        <Input
          size="xs"
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            const path = pathFromSearch(value);
            if (!path) return;
            e.preventDefault();
            onOpenPath(path);
          }}
          data-testid="folder-picker-search"
          placeholder={t('folderPicker.searchPlaceholder')}
          inset="icon-sm"
          autoFocus={false}
        />
      </div>
    </div>
  );
}
