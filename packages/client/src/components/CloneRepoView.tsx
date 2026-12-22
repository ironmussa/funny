import type { GitHubRepo } from '@funny/shared';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { LoadingState } from '@/components/ui/loading-state';
import { toast } from '@/components/ui/toast';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { api } from '@/lib/api';
import { repoFromCloneUrl, repoSearchQuery, unlistedRepoFromInput } from '@/lib/clone-source';
import { toastError } from '@/lib/toast-error';
import { buildPath } from '@/lib/url';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';

import {
  PICKER_BACK_LABEL,
  startViews,
  viewAfterCheck,
  type PickerView,
  type ViewState,
} from './clone-repo/clone-view-state';
import { CloneConfigForm, type CloneDestinationRefusal } from './clone-repo/CloneConfigForm';
import { CloneProgressView } from './clone-repo/CloneProgressView';
import { CloneUrlView } from './clone-repo/CloneUrlView';
import { ConnectGithubView } from './clone-repo/ConnectGithubView';
import { ConnectionErrorView } from './clone-repo/ConnectionErrorView';
import { DeviceFlowView } from './clone-repo/DeviceFlowView';
import { RepoBrowser } from './clone-repo/RepoBrowser';
import { useCloneProgress } from './clone-repo/use-clone-progress';
import { useDeviceFlow } from './clone-repo/use-device-flow';
import { useRepoFeed, useRepoListState } from './clone-repo/use-repo-feed';

interface CloneRepoViewProps {
  onCloningChange?: (cloning: boolean) => void;
  /** Values of an earlier clone to retry: the form opens filled with them. */
  initialValues?: { cloneUrl: string; destinationPath: string; name?: string };
}

interface CloneSubmissionDeps {
  selectedRepo: GitHubRepo | null;
  destinationPath: string;
  projectName: string;
  activeCloneIdRef: React.MutableRefObject<string | null>;
  setIsCloning: (cloning: boolean) => void;
  setClonePhase: (phase: string) => void;
  setClonePercent: (percent: number | undefined) => void;
  setView: (view: ViewState) => void;
  setDestinationPath: (path: string) => void;
}

/** Submits `POST /clone` and handles outside-$HOME destination refusals inline. */
function useCloneSubmission({
  selectedRepo,
  destinationPath,
  projectName,
  activeCloneIdRef,
  setIsCloning,
  setClonePhase,
  setClonePercent,
  setView,
  setDestinationPath,
}: CloneSubmissionDeps) {
  const [destinationRefusal, setDestinationRefusal] = useState<CloneDestinationRefusal | null>(
    null,
  );
  const [allowingLocation, setAllowingLocation] = useState(false);

  const handleClone = async () => {
    if (!selectedRepo || !destinationPath || !projectName) return;
    setDestinationRefusal(null);
    setIsCloning(true);
    setClonePhase('');
    setClonePercent(undefined);
    setView('cloning');

    // Chosen here, so events that arrive before the response still match.
    const cloneId = crypto.randomUUID();
    activeCloneIdRef.current = cloneId;
    const result = await api.cloneRepo(
      selectedRepo.clone_url,
      destinationPath,
      projectName,
      cloneId,
    );
    if (result.isErr()) {
      activeCloneIdRef.current = null;
      const outsideHome = 'code' in result.error && result.error.code === 'outside-home';
      if (outsideHome) {
        setDestinationRefusal({
          path: destinationPath,
          message: result.error.message,
          outsideHome: true,
        });
      } else {
        toastError(result.error, 'cloneRepo');
      }
      setIsCloning(false);
      setView('clone-config');
    }
    // Success and failure arrive as the clone's last `clone:progress` event.
  };

  const handleAllowLocation = async () => {
    if (!destinationRefusal || allowingLocation) return;
    setAllowingLocation(true);
    const result = await api.addAllowedBrowseRoot(destinationRefusal.path);
    setAllowingLocation(false);
    if (result.isErr()) {
      setDestinationRefusal({
        path: destinationRefusal.path,
        message: result.error.message,
        outsideHome: false,
      });
      return;
    }
    setDestinationRefusal(null);
    await handleClone();
  };

  return {
    destinationRefusal,
    allowingLocation,
    handleClone,
    allowLocation: () => void handleAllowLocation(),
    changeDestination: (path: string) => {
      setDestinationPath(path);
      setDestinationRefusal(null);
    },
    leaveForm: (to: ViewState) => {
      setDestinationRefusal(null);
      setView(to);
    },
  };
}

export function CloneRepoView({ onCloningChange, initialValues }: CloneRepoViewProps = {}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const navigate = useNavigate();
  const loadProjects = useProjectStore((s) => s.loadProjects);
  const setAddProjectOpen = useUIStore((s) => s.setAddProjectOpen);
  const generalSettingsOpen = useUIStore((s) => s.generalSettingsOpen);

  const [view, setView] = useState<ViewState>('checking');

  useEffect(() => {
    onCloningChange?.(view === 'cloning');
  }, [view, onCloningChange]);
  const [ghUser, setGhUser] = useState<{
    login: string;
    avatar_url: string;
    name: string | null;
  } | null>(null);
  const [tokenSource, setTokenSource] = useState<'profile' | 'cli' | null>(null);

  // Repos state
  const repoList = useRepoListState();
  const {
    repos,
    setRepos,
    search,
    setSearch,
    debouncedSearch,
    loadingRepos,
    highlightedIndex,
    setHighlightedIndex,
    listRef,
    sentinelRef,
  } = repoList;

  // Clone config state
  const [selectedRepo, setSelectedRepo] = useState<GitHubRepo | null>(() =>
    initialValues ? repoFromCloneUrl(initialValues.cloneUrl, initialValues.name) : null,
  );
  const [destinationPath, setDestinationPath] = useState(initialValues?.destinationPath ?? '');
  const [projectName, setProjectName] = useState(
    () =>
      initialValues?.name ?? (initialValues ? repoFromCloneUrl(initialValues.cloneUrl).name : ''),
  );
  const retryingRef = useRef(!!initialValues);
  /** Where the form's Back goes: the list, or the URL input without GitHub. */
  const [pickerView, setPickerView] = useState<PickerView>('repos');
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [_isCloning, setIsCloning] = useState(false);

  // Clone progress from WebSocket
  const {
    clonePhase,
    setClonePhase,
    clonePercent,
    setClonePercent,
    phaseChanged,
    activeCloneIdRef,
  } = useCloneProgress({ t, loadProjects, setAddProjectOpen, setIsCloning, setView });

  const loadGhUser = useCallback(async () => {
    const result = await api.githubUser();
    if (result.isOk()) {
      setGhUser(result.value);
    }
  }, []);

  // The state updates run when the status request settles, never synchronously
  // in the effects that call this.
  const checkConnection = useCallback(async () => {
    return api.githubStatus().then(async (result) => {
      if (result.isOk()) {
        if (result.value.connected) {
          setTokenSource(result.value.source ?? 'profile');
          await loadGhUser();
        } else {
          setTokenSource(null);
        }
        const start = startViews(result.value.connected, retryingRef.current);
        retryingRef.current = false;
        setPickerView(start.picker);
        setView((current) => viewAfterCheck(current, start.view));
      } else {
        // API call itself failed (network error, server down, etc.)
        setView('error');
      }
    });
  }, [loadGhUser]);

  // Check initial connection status
  useEffect(() => {
    checkConnection();
  }, [checkConnection]);

  // Re-check when general settings dialog closes (user may have added a token)
  useEffect(() => {
    if (!generalSettingsOpen && (view === 'connect' || view === 'error')) {
      checkConnection();
    }
  }, [generalSettingsOpen, view, checkConnection]);

  const selectRepo = (repo: GitHubRepo, from: PickerView = 'repos') => {
    setPickerView(from);
    setSelectedRepo(repo);
    setProjectName(repo.name);
    setView('clone-config');
  };
  // The repository the search text names, unless the list already shows it.
  const urlRepo = unlistedRepoFromInput(search, repos);
  const { handleSearchKeyDown } = useRepoFeed(view, repoList, urlRepo, selectRepo);

  const deviceFlow = useDeviceFlow({ t, loadGhUser, setView });

  const submission = useCloneSubmission({
    selectedRepo,
    destinationPath,
    projectName,
    activeCloneIdRef,
    setIsCloning,
    setClonePhase,
    setClonePercent,
    setView,
    setDestinationPath,
  });

  const disconnect = async () => {
    await api.githubDisconnect();
    setGhUser(null);
    setRepos([]);
    setView('connect');
    toast.success(t('github.disconnected'));
  };

  // ── Render ─────────────────────────────────────

  // Loading / Checking state
  if (view === 'checking') {
    return <LoadingState padding="lg" fill={false} testId="clone-repo-checking" />;
  }

  // Error state — API call failed (network error, server down, etc.)
  if (view === 'error') {
    return (
      <ConnectionErrorView
        onRetry={() => {
          setView('checking');
          checkConnection();
        }}
      />
    );
  }

  // Connect state
  if (view === 'connect') {
    return (
      <ConnectGithubView
        onConnect={deviceFlow.startDeviceFlow}
        onUseToken={() => navigate(buildPath('/preferences/github'))}
        onCloneUrl={() => setView('url')}
      />
    );
  }

  // Clone by URL, without a GitHub connection
  if (view === 'url') {
    return (
      <CloneUrlView
        onBack={() => setView('connect')}
        onSelect={(repo) => selectRepo(repo, 'url')}
      />
    );
  }

  // Device Flow state
  if (view === 'device-flow') {
    return (
      <DeviceFlowView
        userCode={deviceFlow.userCode}
        verificationUri={deviceFlow.verificationUri}
        codeCopied={deviceFlow.codeCopied}
        onCopyCode={deviceFlow.copyCode}
        onCancel={deviceFlow.cancel}
      />
    );
  }

  // Repo browser state
  if (view === 'repos') {
    return (
      <RepoBrowser
        ghUser={ghUser}
        tokenSource={tokenSource}
        onDisconnect={disconnect}
        search={search}
        onSearchChange={setSearch}
        debouncedSearch={repoSearchQuery(debouncedSearch)}
        urlRepo={urlRepo}
        onSearchKeyDown={handleSearchKeyDown}
        repos={repos}
        loadingRepos={loadingRepos}
        highlightedIndex={highlightedIndex}
        onHighlight={setHighlightedIndex}
        onSelect={selectRepo}
        listRef={listRef}
        sentinelRef={sentinelRef}
        now={now}
      />
    );
  }

  // Clone config state
  if (view === 'clone-config' && selectedRepo) {
    return (
      <CloneConfigForm
        selectedRepo={selectedRepo}
        projectName={projectName}
        onProjectNameChange={setProjectName}
        destinationPath={destinationPath}
        onDestinationPathChange={submission.changeDestination}
        destinationRefusal={submission.destinationRefusal}
        allowingLocation={submission.allowingLocation}
        onAllowLocation={submission.allowLocation}
        folderPickerOpen={folderPickerOpen}
        onFolderPickerOpenChange={setFolderPickerOpen}
        backLabel={t(PICKER_BACK_LABEL[pickerView])}
        onBack={() => submission.leaveForm(pickerView)}
        onClone={submission.handleClone}
      />
    );
  }

  // Cloning state
  if (view === 'cloning') {
    return (
      <CloneProgressView
        repoFullName={selectedRepo?.full_name}
        clonePhase={clonePhase}
        clonePercent={clonePercent}
        phaseChanged={phaseChanged}
      />
    );
  }

  return null;
}
