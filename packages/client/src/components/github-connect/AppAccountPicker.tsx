import type { GithubAppAccount } from '@funny/shared/contracts/github-app';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** Where the App is created: the personal account, an organization, or one typed by hand. */
export type AppAccountChoice = 'user' | `org:${string}` | 'other';

/**
 * What the target picker shows: its labels, the listed organizations, and
 * whether the search names an organization that is not listed (offered as
 * typed).
 */
function targetView(accounts: GithubAppAccount[], choice: AppAccountChoice, search: string) {
  const personal = accounts.find((a) => a.type === 'user');
  const orgs = accounts.filter((a) => a.type === 'org');
  const personalLabel = personal ? `${personal.login} (personal account)` : 'Personal account';
  const otherLabel = orgs.length > 0 ? 'Another organization…' : 'An organization…';
  const labels = new Map([
    ['user', personalLabel],
    ['other', otherLabel],
  ]);
  const label = labels.get(choice) ?? choice.slice(4);
  const typed = search.trim();
  const typedIsListed = orgs.some((a) => a.login.toLowerCase() === typed.toLowerCase());
  const offerTyped = typed !== '' && !typedIsListed && personal?.login !== typed;
  return { orgs, personalLabel, otherLabel, label, typed, offerTyped };
}

/**
 * Where to create the App: the personal account, one of the admin's
 * organizations (searchable, an admin may have many), or another one typed by
 * hand. A search that matches no listed organization offers to use it as typed.
 */
export function AppAccountPicker({
  accounts,
  choice,
  onChoice,
  onOrg,
}: {
  accounts: GithubAppAccount[];
  choice: AppAccountChoice;
  onChoice: (choice: AppAccountChoice) => void;
  onOrg: (org: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const listId = useId();
  const { orgs, personalLabel, otherLabel, label, typed, offerTyped } = targetView(
    accounts,
    choice,
    search,
  );

  const pick = (next: AppAccountChoice) => {
    onChoice(next);
    setOpen(false);
    setSearch('');
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          className="w-64 justify-between"
          data-testid="github-app-target"
        >
          <span className="truncate">{label}</span>
          <ChevronsUpDown className="icon-xs ml-1 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent padding="none" className="w-64" align="start">
        <Command>
          <CommandInput
            placeholder="Search organizations…"
            value={search}
            onValueChange={setSearch}
            data-testid="github-app-target-search"
          />
          <CommandList id={listId}>
            <CommandGroup>
              <TargetItem
                value={personalLabel}
                selected={choice === 'user'}
                onSelect={() => pick('user')}
                testId="github-app-target-user"
              />
              {orgs.map((a) => (
                <TargetItem
                  key={a.login}
                  value={a.login}
                  selected={choice === `org:${a.login}`}
                  onSelect={() => pick(`org:${a.login}`)}
                  testId={`github-app-target-org-${a.login}`}
                />
              ))}
              <CommandItem
                forceMount
                value={`__other__ ${typed}`}
                onSelect={() => {
                  onOrg(offerTyped ? typed : '');
                  pick('other');
                }}
                data-testid="github-app-target-other"
              >
                <Check
                  className={cn('mr-2 h-3 w-3', choice === 'other' ? 'opacity-100' : 'opacity-0')}
                />
                {offerTyped ? `Use organization “${typed}”` : otherLabel}
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function TargetItem({
  value,
  selected,
  onSelect,
  testId,
}: {
  value: string;
  selected: boolean;
  onSelect: () => void;
  testId: string;
}) {
  return (
    <CommandItem value={value} onSelect={onSelect} data-testid={testId}>
      <Check className={cn('mr-2 h-3 w-3', selected ? 'opacity-100' : 'opacity-0')} />
      <span className="truncate">{value}</span>
    </CommandItem>
  );
}
