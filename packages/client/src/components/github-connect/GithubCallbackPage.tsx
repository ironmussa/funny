/**
 * Where GitHub returns the browser, `/github/callback` (openspec
 * github-app-one-click-connect, D2). The return is completed in the user's own
 * session; the server says whether one more page on GitHub follows or which
 * page of funny to go back to.
 */
import type { CompleteGithubConnectionBody } from '@funny/shared/contracts/github-connection';
import { CircleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/loading-state';
import { githubConnectionApi } from '@/lib/api/github-connection';
import type { GithubReturn } from '@/lib/github-return';

import { leaveTo } from './leave-to';

/** What the server is told, or null when there is nothing to complete. */
function answerOf({ code, state, setupAction }: GithubReturn): CompleteGithubConnectionBody | null {
  return code || state || setupAction ? { code, state, setupAction } : null;
}

export function GithubCallbackPage({ back }: { back: GithubReturn }) {
  const { t } = useTranslation();
  const started = useRef(false);
  const answer = answerOf(back);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    // A return works once: never send it twice (StrictMode runs effects again).
    if (started.current || !answer) return;
    started.current = true;
    void githubConnectionApi.completeGithubConnection(answer).match(
      (next) => leaveTo(next.next === 'github' ? next.url : next.returnTo),
      (error) => setFailure(error.message),
    );
  }, [answer]);

  const message =
    failure ??
    (answer
      ? null
      : back.error
        ? t('githubConnect.appNotCreated', 'GitHub did not create the App. Start again from funny.')
        : t('githubConnect.nothingToFinish', 'There is nothing to finish here.'));

  return (
    <main
      className="bg-background text-foreground flex min-h-screen flex-col"
      data-testid="github-callback"
    >
      {message === null ? (
        <LoadingState label={t('githubConnect.finishing', 'Connecting GitHub…')} />
      ) : (
        <div
          className="m-auto flex max-w-md flex-col items-center gap-3 p-6 text-center"
          data-testid="github-callback-failed"
        >
          <CircleAlert className="text-muted-foreground size-8" aria-hidden />
          <p className="text-muted-foreground text-base">{message}</p>
          <Button
            size="sm"
            onClick={() => leaveTo('/preferences/github')}
            data-testid="github-callback-back"
          >
            {t('githubConnect.openSettings', 'Open GitHub settings')}
          </Button>
        </div>
      )}
    </main>
  );
}
