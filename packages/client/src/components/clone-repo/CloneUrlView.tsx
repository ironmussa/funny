import type { GitHubRepo } from '@funny/shared';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { repoFromInput } from '@/lib/clone-source';

interface CloneUrlViewProps {
  onBack: () => void;
  onSelect: (repo: GitHubRepo) => void;
}

/** Names a repository by URL, for a user who has not connected GitHub. */
export function CloneUrlView({ onBack, onSelect }: CloneUrlViewProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const repo = repoFromInput(value);
  const invalid = value.trim() !== '' && !repo;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (repo) onSelect(repo);
      }}
    >
      <Button
        type="button"
        variant="muted"
        size="sm"
        className="-ml-2"
        onClick={onBack}
        data-testid="clone-url-back"
      >
        <ArrowLeft className="icon-sm mr-1" />
        {t('common.back')}
      </Button>
      <div>
        <label htmlFor="clone-url-input" className="mb-1.5 block text-sm font-medium">
          {t('github.cloneUrl.label')}
        </label>
        <Input
          id="clone-url-input"
          data-testid="clone-url-input"
          placeholder="https://github.com/owner/repo"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={invalid}
          aria-describedby="clone-url-hint"
        />
        <p id="clone-url-hint" className="text-muted-foreground mt-1.5 text-xs">
          {invalid ? t('github.cloneUrl.formats') : t('github.cloneUrl.publicHint')}
        </p>
      </div>
      <Button type="submit" className="w-full" disabled={!repo} data-testid="clone-url-continue">
        {t('common.continue')}
      </Button>
    </form>
  );
}
