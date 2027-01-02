import type { PermissionMode, ThreadMode } from '@funny/shared';
import { AUTO_MODEL, DEFAULT_PROVIDER, isAutoModel } from '@funny/shared/models';
import type { ToolPolicyId } from '@funny/shared/tool-policy';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { toast } from '@/components/ui/toast';
import { useAutoModelAvailable } from '@/data/model-router/hooks';
import { useProjectSandbox } from '@/data/runner/hooks';
import { useRunnerProviders } from '@/data/runner/hooks';
import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { applySandboxModelGroups } from '@/hooks/use-runner-provider-groups';
import { isProviderOff } from '@/hooks/use-runner-provider-groups';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { useUnifiedPromptModelGroups } from '@/hooks/use-unified-prompt-model-groups';
import {
  filterVisibleModelGroups,
  getEffortLevels,
  normalizeEffort,
  parseUnifiedModel,
  withAutoModel,
} from '@/lib/providers';
import { buildRuntimeModes, isSandboxRuntimeChoice } from '@/lib/thread-payload';
import { runsInSandbox } from '@/lib/thread-variant';
import { useSettingsStore } from '@/stores/settings-store';
import { useUIStore } from '@/stores/ui-store';

type ModelGroups = { disabled?: boolean; models: { value: string }[] }[];

const isAutoChoice = (unifiedModel: string) => isAutoModel(parseUnifiedModel(unifiedModel).model);

/** First usable model when the current selection can't run on the target, else undefined. */
function findSandboxFallbackModel(groups: ModelGroups, unifiedModel: string) {
  const usableModels = groups.filter((g) => !g.disabled).flatMap((g) => g.models);
  // The automatic model stays selected: it only moves to a provider the sandbox has.
  const usable =
    (isAutoChoice(unifiedModel)
      ? usableModels.find(({ value }) => isAutoChoice(value))
      : undefined) ?? usableModels[0];
  const selectedUsable = groups.some(
    (g) => !g.disabled && g.models.some((m) => m.value === unifiedModel),
  );
  return usable && !selectedUsable ? usable.value : undefined;
}

/** The composer's sandbox on/off toggle for the project, or null when it has none. */
export interface SandboxToggle {
  /** The project whose sandbox it is. */
  projectId: string;
  label: string;
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

/**
 * The project's sandbox toggle (change project-sandboxes): shown for a new,
 * non-scratch thread when the user configured a sandbox for the project. It
 * starts at the configured default; a choice only holds for that project.
 */
export function useSandboxToggle(projectId: string | null | undefined, offered: boolean) {
  const { sandbox } = useProjectSandbox(offered ? projectId : null);
  const [choice, setChoice] = useState<{ projectId: string; enabled: boolean } | null>(null);
  return useMemo((): SandboxToggle | null => {
    if (!sandbox) return null;
    const { projectId: id, mode } = sandbox.settings;
    const enabledByDefault = mode === 'sandbox';
    return {
      projectId: id,
      label: sandbox.connection?.label ?? 'Sandbox',
      enabled: choice?.projectId === id ? choice.enabled : enabledByDefault,
      setEnabled: (enabled) => setChoice({ projectId: id, enabled }),
    };
  }, [sandbox, choice]);
}

/** Runtime (local / launcher / project sandbox) + worktree toggle for the composer. */
export function usePromptRuntime({
  isNewThread,
  projectId,
  launcherUrl,
  defaultThreadMode,
  fixedThreadMode,
  onWorktreeModeChange,
}: {
  isNewThread: boolean;
  projectId: string | null | undefined;
  launcherUrl: string | null | undefined;
  defaultThreadMode: string;
  /** Mode of a thread that exists already; the project's default and the toggle do not apply. */
  fixedThreadMode?: ThreadMode;
  onWorktreeModeChange?: (enabled: boolean) => void;
}) {
  // Follows the caller's runtime row until they flip the toggle for this
  // project. The row loads asynchronously, so seeding state once from it would
  // start a worktree user on `local` and create a local thread by mistake.
  const [choice, setChoice] = useState<{ projectId: string | null | undefined; value: boolean }>();
  const chosen = choice?.projectId === projectId ? choice?.value : undefined;
  const createWorktree = fixedThreadMode
    ? fixedThreadMode === 'worktree'
    : (chosen ?? defaultThreadMode === 'worktree');
  const setCreateWorktree = useCallback(
    (v: boolean) => {
      setChoice({ projectId, value: v });
      onWorktreeModeChange?.(v);
    },
    [projectId, onWorktreeModeChange],
  );
  const [selectedRuntime, setRuntime] = useState<string>('local');
  // The new thread's tool policy (openspec agent-tool-policy): Default unless chosen.
  const [toolPolicy, setToolPolicy] = useState<ToolPolicyId>('default');
  const hasLauncher = !!launcherUrl;
  // Scratch threads have no repository to clone: never a sandbox.
  const isScratch = useUIStore((s) => s.newThreadIsScratch);
  const sandboxToggle = useSandboxToggle(projectId, isNewThread && !isScratch);
  const runtimeModes = useMemo(() => buildRuntimeModes({ hasLauncher }), [hasLauncher]);
  // A sandbox that is on replaces the local / remote choice.
  const runtime = sandboxToggle?.enabled ? 'sandbox' : selectedRuntime;
  return {
    createWorktree,
    setCreateWorktree,
    runtime,
    setRuntime,
    toolPolicy,
    setToolPolicy,
    runtimeModes,
    hasLauncher,
    sandboxToggle,
  };
}

/** Visible model groups, restricted to sandbox-capable providers when targeting a sandbox. */
function useVisibleModelGroups(unifiedModel: string, targetsSandbox: boolean) {
  const { t } = useTranslation();
  const autoModel = useAutoModelAvailable();
  const baseUnifiedModelGroups = useUnifiedPromptModelGroups();
  const hiddenPromptModels = useSettingsStore((s) => s.hiddenPromptModels);
  return useMemo(() => {
    const visible = filterVisibleModelGroups(
      baseUnifiedModelGroups,
      hiddenPromptModels,
      unifiedModel,
    );
    const onTarget = (groups: typeof visible) =>
      targetsSandbox ? applySandboxModelGroups(groups) : groups;
    const selected = parseUnifiedModel(unifiedModel);
    // A thread set to Auto keeps it while the server has not said whether it offers it.
    if (!autoModel && !isAutoModel(selected.model)) return onTarget(visible);
    const provider = targetsSandbox ? DEFAULT_PROVIDER : selected.provider;
    const labels = { group: t('thread.model.auto'), option: t('thread.model.autoOption') };
    return withAutoModel(onTarget(visible), provider, labels, onTarget(baseUnifiedModelGroups));
  }, [baseUnifiedModelGroups, hiddenPromptModels, unifiedModel, targetsSandbox, autoModel, t]);
}

/** Calls `onProviderChange` once per distinct provider, whatever the source of the change. */
function useProviderChangeNotifier(
  currentProvider: string,
  onProviderChange: ((provider: string) => void) | undefined,
) {
  const lastNotifiedProviderRef = useRef<string | undefined>(undefined);
  const notifyProviderChange = useCallback(
    (nextProvider: string) => {
      if (lastNotifiedProviderRef.current === nextProvider) return;
      lastNotifiedProviderRef.current = nextProvider;
      onProviderChange?.(nextProvider);
    },
    [onProviderChange],
  );
  // Intentional live-draft synchronization: provider can change from the model
  // picker or from active-thread/default hydration effects. The ref keeps the
  // parent callback idempotent across both sources.
  useEffect(() => {
    notifyProviderChange(currentProvider);
  }, [currentProvider, notifyProviderChange]);
  return notifyProviderChange;
}

interface ModelSelectionArgs {
  isNewThread: boolean;
  runtime: string;
  defaultProvider: string;
  defaultModel: string;
  defaultEffort: string;
  activeThreadProvider: string | null | undefined;
  activeThreadModel: string | null | undefined;
  activeThreadLastEffort: string | null | undefined;
  activeThreadRuntime: string | undefined;
  onProviderChange?: (provider: string) => void;
}

/** Keeps model + effort in sync with the active thread (or project defaults for a new one). */
function useSyncModelWithThread(
  args: ModelSelectionArgs,
  current: { provider: string; model: string },
  setUnifiedModelRaw: (v: string) => void,
  setEffort: (updater: (prev: string) => string) => void,
) {
  const {
    isNewThread,
    activeThreadProvider,
    activeThreadModel,
    activeThreadLastEffort,
    defaultProvider,
    defaultModel,
    defaultEffort,
  } = args;

  useEffect(() => {
    if (!isNewThread && activeThreadProvider && activeThreadModel) {
      setUnifiedModelRaw(`${activeThreadProvider}:${activeThreadModel}`);
    } else if (isNewThread) {
      setUnifiedModelRaw(`${defaultProvider}:${defaultModel}`);
    }
  }, [
    isNewThread,
    activeThreadProvider,
    activeThreadModel,
    defaultProvider,
    defaultModel,
    setUnifiedModelRaw,
  ]);

  useEffect(() => {
    if (isNewThread) {
      setEffort(() => defaultEffort);
      return;
    }
    setEffort((currentEffort) =>
      normalizeEffort(
        activeThreadModel ?? current.model,
        activeThreadProvider ?? current.provider,
        activeThreadLastEffort ?? currentEffort,
      ),
    );
  }, [
    isNewThread,
    defaultEffort,
    activeThreadLastEffort,
    activeThreadModel,
    activeThreadProvider,
    current.model,
    current.provider,
    setEffort,
  ]);
}

/** Unified `provider:model` selection, thinking effort, and the visible model groups. */
function usePromptModelSelection(args: ModelSelectionArgs) {
  const { isNewThread, runtime, defaultProvider, defaultModel, defaultEffort } = args;
  const [unifiedModel, setUnifiedModelRaw] = useState<string>(`${defaultProvider}:${defaultModel}`);
  const [effort, setEffort] = useState<string>(defaultEffort);

  // A sandbox thread (new, or a follow-up on one) doesn't depend on the user's runners.
  const targetsSandbox = isNewThread
    ? isSandboxRuntimeChoice(runtime)
    : runsInSandbox({ runtime: args.activeThreadRuntime });
  const unifiedModelGroups = useVisibleModelGroups(unifiedModel, targetsSandbox);

  const { provider: currentProvider, model: currentModel } = useMemo(
    () => parseUnifiedModel(unifiedModel),
    [unifiedModel],
  );
  const notifyProviderChange = useProviderChangeNotifier(currentProvider, args.onProviderChange);
  const setUnifiedModel = useCallback(
    (nextUnifiedModel: string) => {
      const { provider: nextProvider, model: nextModel } = parseUnifiedModel(nextUnifiedModel);
      if (nextProvider !== currentProvider) {
        notifyProviderChange(nextProvider);
      }
      setEffort((currentEffort) => normalizeEffort(nextModel, nextProvider, currentEffort));
      setUnifiedModelRaw(nextUnifiedModel);
    },
    [currentProvider, notifyProviderChange],
  );
  // A new thread does not start on a provider the user turned off: a default
  // model of one moves to the first model still offered.
  const { activeBuiltins } = useRunnerProviders();
  if (isNewThread && !targetsSandbox && isProviderOff(currentProvider, activeBuiltins)) {
    const offered = unifiedModelGroups
      .filter((group) => !group.disabled)
      .flatMap((group) => group.models)[0]?.value;
    // Auto stays selected: it only takes the name of a provider that is on.
    const next =
      offered && isAutoChoice(unifiedModel)
        ? `${parseUnifiedModel(offered).provider}:${AUTO_MODEL}`
        : offered;
    if (next && next !== unifiedModel) setUnifiedModel(next);
  }
  // Choosing a sandbox moves a selection it can't run to its first usable model.
  // Adjusted during render; the provider notifier reports the new provider
  // from its effect. The fallback is usable, so this settles in one pass.
  const sandboxFallback = targetsSandbox
    ? findSandboxFallbackModel(unifiedModelGroups, unifiedModel)
    : undefined;
  if (sandboxFallback) {
    const { provider: fallbackProvider, model: fallbackModel } = parseUnifiedModel(sandboxFallback);
    setEffort((currentEffort) => normalizeEffort(fallbackModel, fallbackProvider, currentEffort));
    setUnifiedModelRaw(sandboxFallback);
  }
  const effortOptions = useMemo(
    () => getEffortLevels(currentModel, currentProvider),
    [currentProvider, currentModel],
  );

  useSyncModelWithThread(
    args,
    { provider: currentProvider, model: currentModel },
    setUnifiedModelRaw,
    setEffort,
  );

  return {
    unifiedModel,
    setUnifiedModel,
    unifiedModelGroups,
    currentProvider,
    currentModel,
    effort,
    setEffort,
    effortOptions,
  };
}

/** Permission-mode options for the provider (`auto` is Claude-only). */
function usePermissionModeOptions(currentProvider: string) {
  const { t } = useTranslation();
  return useMemo(() => {
    const baseModes: { value: PermissionMode; label: string }[] = [
      { value: 'ask', label: t('prompt.ask') },
      { value: 'plan', label: t('prompt.plan') },
      { value: 'autoEdit', label: t('prompt.autoEdit') },
      { value: 'confirmEdit', label: t('prompt.askBeforeEdits') },
    ];
    if (currentProvider === 'claude') {
      baseModes.splice(2, 0, { value: 'auto', label: t('prompt.auto') });
    }
    return baseModes;
  }, [t, currentProvider]);
}

/** The mode the composer shows for the thread, or undefined to keep the current one. */
function syncedPermissionMode({
  isNewThread,
  activeThreadPermissionMode,
  defaultPermissionMode,
}: {
  isNewThread: boolean;
  activeThreadPermissionMode: string | null | undefined;
  defaultPermissionMode: string;
}): string | undefined {
  if (isNewThread) return defaultPermissionMode;
  return activeThreadPermissionMode || undefined;
}

/**
 * Permission mode for the composer. On an existing thread, picking a mode
 * persists it to the thread (rolling back the picker on failure).
 */
function usePromptPermissionMode({
  isNewThread,
  effectiveThreadId,
  currentProvider,
  defaultPermissionMode,
  activeThreadPermissionMode,
  updateThreadPermissionMode,
}: {
  isNewThread: boolean;
  effectiveThreadId: string | undefined;
  currentProvider: string;
  defaultPermissionMode: string;
  activeThreadPermissionMode: string | null | undefined;
  updateThreadPermissionMode: (threadId: string, mode: PermissionMode) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const modeSource = { isNewThread, activeThreadPermissionMode, defaultPermissionMode };
  const [mode, setMode] = useState<string>(
    () => syncedPermissionMode(modeSource) ?? defaultPermissionMode,
  );
  const modeMutationRef = useRef(0);
  const modes = usePermissionModeOptions(currentProvider);

  /** Saves a picked mode on an existing thread, rolling the picker back on failure. */
  const persistMode = useCallback(
    (nextMode: string) => {
      if (isNewThread || !effectiveThreadId || nextMode === activeThreadPermissionMode) return;

      const mutation = ++modeMutationRef.current;
      // SAFETY: nextMode is a value of usePermissionModeOptions (the mode picker and its
      // shortcut cycle only offer those) or the 'autoEdit' fallback below; all are PermissionModes.
      void updateThreadPermissionMode(effectiveThreadId, nextMode as PermissionMode).then(
        (saved) => {
          // Preserve a newer picker action. The store rolled back the failed
          // update already; this only repairs the hook-local selected value.
          if (!saved && mutation === modeMutationRef.current) {
            setMode(activeThreadPermissionMode ?? defaultPermissionMode);
            toast.error(t('thread.permissionModeSaveFailed', 'Could not save permission mode'));
          }
        },
      );
    },
    [
      activeThreadPermissionMode,
      defaultPermissionMode,
      effectiveThreadId,
      isNewThread,
      t,
      updateThreadPermissionMode,
    ],
  );

  const applyPersistedMode = useCallback(
    (nextMode: string) => {
      setMode(() => nextMode);
      persistMode(nextMode);
    },
    [persistMode],
  );

  // Sync mode with the active thread (or project default for a new thread),
  // adjusted during render when those inputs change.
  useAdjustOnChange([isNewThread, activeThreadPermissionMode, defaultPermissionMode], () => {
    const synced = syncedPermissionMode(modeSource);
    if (synced !== undefined) setMode(synced);
  });

  // Auto mode is Claude-only — fall back to autoEdit when switching providers,
  // during render. Existing threads persist that provider-imposed fallback as
  // well, from the effect below (each fallback bumps `autoFallbacks`).
  const [autoFallbacks, setAutoFallbacks] = useState(0);
  if (mode === 'auto' && currentProvider !== 'claude') {
    setMode('autoEdit');
    setAutoFallbacks((n) => n + 1);
  }
  const persistAutoFallback = useStableCallback(() => persistMode('autoEdit'));
  useEffect(() => {
    if (autoFallbacks > 0) persistAutoFallback();
  }, [autoFallbacks, persistAutoFallback]);

  return { mode, setMode: applyPersistedMode, modes };
}

/** Runtime + model/effort + permission-mode selection for the composer. */
export function usePromptSelection({
  isNewThread,
  effectiveThreadId,
  fixedThreadMode,
  project,
  active,
  onWorktreeModeChange,
  onProviderChange,
}: {
  isNewThread: boolean;
  effectiveThreadId: string | undefined;
  fixedThreadMode?: ThreadMode;
  project: {
    effectiveProject?: { launcherUrl?: string | null };
    resolvedProjectId?: string | null;
    defaultProvider: string;
    defaultModel: string;
    defaultEffort: string;
    defaultPermissionMode: string;
    defaultThreadMode: string;
  };
  active: {
    activeThreadProvider: string | null | undefined;
    activeThreadModel: string | null | undefined;
    activeThreadLastEffort: string | null | undefined;
    activeThreadRuntime: string | undefined;
    activeThreadPermissionMode: string | null | undefined;
    updateThreadPermissionMode: (threadId: string, mode: PermissionMode) => Promise<boolean>;
  };
  onWorktreeModeChange?: (enabled: boolean) => void;
  onProviderChange?: (provider: string) => void;
}) {
  const runtimeState = usePromptRuntime({
    isNewThread,
    projectId: project.resolvedProjectId,
    launcherUrl: project.effectiveProject?.launcherUrl,
    defaultThreadMode: project.defaultThreadMode,
    fixedThreadMode,
    onWorktreeModeChange,
  });
  const model = usePromptModelSelection({
    isNewThread,
    runtime: runtimeState.runtime,
    defaultProvider: project.defaultProvider,
    defaultModel: project.defaultModel,
    defaultEffort: project.defaultEffort,
    activeThreadProvider: active.activeThreadProvider,
    activeThreadModel: active.activeThreadModel,
    activeThreadLastEffort: active.activeThreadLastEffort,
    activeThreadRuntime: active.activeThreadRuntime,
    onProviderChange,
  });
  const permission = usePromptPermissionMode({
    isNewThread,
    effectiveThreadId,
    currentProvider: model.currentProvider,
    defaultPermissionMode: project.defaultPermissionMode,
    activeThreadPermissionMode: active.activeThreadPermissionMode,
    updateThreadPermissionMode: active.updateThreadPermissionMode,
  });
  return { runtimeState, model, permission };
}
