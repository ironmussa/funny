import { useCallback, useState } from 'react';

import { useGitStatusLookup } from '@/data/git/hooks';

const NO_PROJECTS: readonly string[] = [];

/**
 * Git statuses for a thread list's Git filter. `wholeProjects` are asked for
 * every thread's status only once that is needed: the list asks for the rows it
 * shows, and only filtering by git state, or the counts in that filter's menu,
 * need the rest.
 */
export function useFilterGitStatus(wholeProjects: readonly string[], filtering: boolean) {
  const [gitMenuOpened, setGitMenuOpened] = useState(false);
  const statusOf = useGitStatusLookup(filtering || gitMenuOpened ? wholeProjects : NO_PROJECTS);
  const openGitMenu = useCallback(() => setGitMenuOpened(true), []);
  return { statusOf, openGitMenu };
}
