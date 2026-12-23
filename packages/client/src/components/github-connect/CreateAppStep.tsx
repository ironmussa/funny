/**
 * The first admin's step on a server without a GitHub App (openspec
 * github-app-one-click-connect): GitHub takes the App as a form post, creates
 * it, asks for its repositories and for the admin's own authorization, and
 * returns to `/github/callback`. The account of the project's repository is
 * proposed, so there is nothing to type.
 */
import type { GithubAppAccount, GithubAppAccounts } from '@funny/shared/contracts/github-app';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { useGithubAppAccounts } from '@/data/github-connection/hooks';
import { githubAppApi } from '@/lib/api/github-app';
import { toastError } from '@/lib/toast-error';

import { AppAccountPicker, type AppAccountChoice } from './AppAccountPicker';
import { currentPage } from './leave-to';

/** What the manifest flow is started for: the personal account or an organization. */
function manifestTarget(choice: AppAccountChoice, org: string) {
  if (choice === 'user') return { target: 'user' as const };
  return { target: 'org' as const, org: choice === 'other' ? org.trim() : choice.slice(4) };
}

/** The listed accounts, with the proposed one among them. */
function offeredAccounts(data: GithubAppAccounts | undefined): GithubAppAccount[] {
  const accounts = data?.accounts ?? [];
  const proposed = data?.proposed;
  if (proposed?.type !== 'org' || accounts.some((a) => a.login === proposed.login)) return accounts;
  return [...accounts, proposed];
}

function proposedChoice(data: GithubAppAccounts | undefined): AppAccountChoice {
  return data?.proposed?.type === 'org' ? `org:${data.proposed.login}` : 'user';
}

interface TripProps {
  projectId?: string;
  /** The page the trip ends on; the page the user is on by default. */
  returnTo?: string;
}

type Manifest = { action: string; manifest: string };

/** GitHub takes a new App only as a form post: submitted as soon as it is rendered. */
function ManifestForm({ action, manifest }: Manifest) {
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => formRef.current?.submit(), []);
  return (
    <form ref={formRef} method="post" action={action} className="hidden">
      <input type="hidden" name="manifest" value={manifest} />
    </form>
  );
}

function OthersCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        data-testid="github-connect-others"
      />
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {t('githubConnect.others', 'Other people on this server will connect too')}
      </label>
    </div>
  );
}

/** Start the App's creation; `manifest` is what to post to GitHub once the server answered. */
function useCreateApp({ projectId, returnTo }: TripProps) {
  const [busy, setBusy] = useState(false);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const create = async (target: ReturnType<typeof manifestTarget> & { public?: boolean }) => {
    setBusy(true);
    const result = await githubAppApi.startGithubAppManifest({
      ...target,
      projectId,
      returnTo: returnTo ?? currentPage(),
    });
    if (result.isErr()) {
      setBusy(false);
      toastError(result.error);
      return;
    }
    setManifest({ action: result.value.action, manifest: result.value.manifest });
  };
  return { busy, manifest, create };
}

export function CreateAppStep(props: TripProps) {
  const { t } = useTranslation();
  const { data, isPending } = useGithubAppAccounts(props.projectId);
  const { busy, manifest, create } = useCreateApp(props);
  const [picked, setPicked] = useState<AppAccountChoice | null>(null);
  const [org, setOrg] = useState('');
  const [othersConnect, setOthersConnect] = useState(true);

  const choice = picked ?? proposedChoice(data);
  const incomplete = choice === 'other' && !org.trim();
  const connect = () =>
    void create({
      ...manifestTarget(choice, org),
      ...(data?.otherUsers && { public: othersConnect }),
    });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <AppAccountPicker
          accounts={offeredAccounts(data)}
          choice={choice}
          onChoice={setPicked}
          onOrg={setOrg}
        />
        {choice === 'other' && (
          <Input
            className="w-56"
            placeholder={t(
              'githubConnect.organizationPlaceholder',
              'Organization name, as in github.com/<name>',
            )}
            value={org}
            onChange={(e) => setOrg(e.target.value)}
            data-testid="github-app-org"
          />
        )}
        <Button
          size="sm"
          onClick={connect}
          disabled={busy || isPending || incomplete}
          data-testid="github-connect-create-app"
        >
          {t('githubConnect.connect', 'Connect GitHub')}
        </Button>
      </div>
      {data?.otherUsers && <OthersCheckbox checked={othersConnect} onChange={setOthersConnect} />}
      {manifest && <ManifestForm {...manifest} />}
    </div>
  );
}
