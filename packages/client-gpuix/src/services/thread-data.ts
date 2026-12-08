import type {
  AuthSessionState,
  StoreApi,
  ThreadNavigationState,
  ThreadWorkspaceState,
} from '@funny/client-core';
import type {
  GitStatusInfo,
  PaginatedMessages,
  PaginatedThreadsResponse,
  Project,
  ThreadWithMessages,
} from '@funny/shared';
import type { ToolCallOutputResponse } from '@funny/shared/contracts/threads';
import type { JsonObject } from '@funny/shared/json';

import type { NativeGitStatusState } from '../git-status-state';
import type { NativeClientComposition } from '../platform/composition';
import type { NativeAuthService } from './auth';
import { NativeApiError, nativeJsonRequest } from './native-api';

export class NativeThreadDataService {
  /** Threads whose first page this service fetched (an event alone leaves a partial thread). */
  private readonly loadedThreadIds = new Set<string>();

  constructor(
    private readonly options: {
      composition: NativeClientComposition;
      auth: NativeAuthService;
      authState: StoreApi<AuthSessionState>;
      navigation: StoreApi<ThreadNavigationState>;
      workspace: StoreApi<ThreadWorkspaceState>;
      gitStatus: StoreApi<NativeGitStatusState>;
    },
  ) {}

  async loadNavigation(): Promise<void> {
    const organizationId = this.options.authState.getState().activeOrganization?.id;
    const projects = await this.request<Project[]>(
      `/projects${organizationId ? `?orgId=${encodeURIComponent(organizationId)}` : ''}`,
    );
    this.options.navigation.getState().replaceProjects(projects);
    await Promise.all([
      ...projects.map(async (project) => {
        const page = await this.query<PaginatedThreadsResponse>('threads.list', {
          projectId: project.id,
          limit: 100,
        });
        this.options.navigation
          .getState()
          .replaceProjectThreads(project.id, page.threads, page.total);
      }),
      this.loadScratchThreads(),
      this.loadSharedThreads(),
    ]);
    void this.loadGitStatuses(projects.map((project) => project.id));
  }

  async loadScratchThreads(): Promise<void> {
    const page = await this.query<PaginatedThreadsResponse>('threads.scratch', { limit: 100 });
    this.options.navigation.getState().replaceScratchThreads(page.threads, page.total);
  }

  async loadSharedThreads(): Promise<void> {
    const page = await this.request<{ threads: ThreadWithMessages[] }>('/threads/shared-with-me');
    this.options.navigation.getState().replaceSharedThreads(page.threads, page.threads.length);
  }

  async loadProjectGitStatus(projectId: string): Promise<void> {
    try {
      const response = await this.request<{ statuses?: GitStatusInfo[] }>(
        `/git/status?projectId=${encodeURIComponent(projectId)}`,
      );
      if (Array.isArray(response.statuses)) {
        this.options.gitStatus.getState().replace(response.statuses);
      }
    } catch (error) {
      this.options.composition.platform.diagnostics.report({
        capability: 'transport',
        operation: 'git-status.request',
        error,
      });
    }
  }

  async loadGitStatuses(projectIds: readonly string[]): Promise<void> {
    await Promise.all(projectIds.map((projectId) => this.loadProjectGitStatus(projectId)));
  }

  async selectThread(threadId: string): Promise<boolean> {
    this.options.workspace.getState().selectThread(threadId);
    const loaded = await this.loadThread(threadId);
    if (loaded) this.navigateToThread(threadId);
    return loaded;
  }

  /**
   * Marks `threadId` as the selected thread without fetching it again when its
   * first page is already loaded: a grid column that is clicked is already live.
   */
  async focusThread(threadId: string): Promise<boolean> {
    const data = this.options.workspace.getState().byThreadId[threadId];
    if (!data || data.error || !this.loadedThreadIds.has(threadId))
      return this.selectThread(threadId);
    this.options.workspace.getState().selectThread(threadId);
    this.navigateToThread(threadId);
    return true;
  }

  /** Loads the first page of `threadId` (a grid column) without selecting it. */
  async ensureThreadLoaded(threadId: string): Promise<boolean> {
    const data = this.options.workspace.getState().byThreadId[threadId];
    if (data && !data.error && (data.loading || this.loadedThreadIds.has(threadId))) return true;
    return this.loadThread(threadId);
  }

  /** Fetches the first page of `threadId`, its run and its pending permission. */
  async loadThread(threadId: string): Promise<boolean> {
    this.options.workspace.getState().setLoading(threadId, true);
    try {
      const thread = await this.query<ThreadWithMessages>('threads.get', {
        id: threadId,
        messageLimit: 100,
      });
      this.options.navigation.getState().patchThread(threadId, thread);
      this.options.workspace.getState().replaceInitialPage(threadId, {
        messages: thread.messages,
        hasMore: thread.hasMore ?? false,
        hasMoreAfter: thread.hasMoreAfter,
        total: thread.total,
        windowStart: thread.windowStart,
      });
      this.options.workspace.getState().setRun(threadId, {
        status: thread.status,
        runId: thread.pendingPermissionRequest?.runId ?? null,
      });
      this.options.workspace
        .getState()
        .setPermission(
          threadId,
          thread.pendingPermissionRequest
            ? { ...thread.pendingPermissionRequest, status: 'active' }
            : null,
        );
      this.loadedThreadIds.add(threadId);
      return true;
    } catch (error) {
      this.options.workspace.getState().setError(threadId, this.errorMessage(error));
      return false;
    }
  }

  async loadOlder(threadId: string): Promise<boolean> {
    const data = this.options.workspace.getState().byThreadId[threadId];
    const cursor = data?.messageIds[0];
    if (!cursor || !data.hasMore || data.loading) return false;
    this.options.workspace.getState().setLoading(threadId, true);
    try {
      const page = await this.query<PaginatedMessages>('threads.messages', {
        id: threadId,
        cursor,
        limit: 50,
        direction: 'before',
      });
      this.options.workspace.getState().prependOlderPage(threadId, page);
      return true;
    } catch (error) {
      this.options.workspace.getState().setError(threadId, this.errorMessage(error));
      return false;
    }
  }

  /**
   * The whole output of a tool call the thread page holds truncated (head and
   * tail, `@funny/shared/tool-output`), read through `threads.toolCallOutput`.
   * Not stored: the workspace keeps the truncated form.
   */
  async loadToolCallOutput(threadId: string, toolCallId: string): Promise<string | null> {
    try {
      const result = await this.query<ToolCallOutputResponse>('threads.toolCallOutput', {
        id: threadId,
        toolCallId,
      });
      return result.output;
    } catch (error) {
      this.options.composition.platform.diagnostics.report({
        capability: 'transport',
        operation: 'tool-call-output.request',
        error,
      });
      if (error instanceof NativeApiError && error.status === 401)
        this.options.auth.rejectSession();
      throw error;
    }
  }

  async resyncSelected(): Promise<void> {
    const threadId = this.options.workspace.getState().selectedThreadId;
    if (threadId) await this.selectThread(threadId);
  }

  /** Reloads the threads open in the grid (after a reconnect or a refocus). */
  async resyncThreads(threadIds: readonly string[]): Promise<void> {
    const selected = this.options.workspace.getState().selectedThreadId;
    await Promise.all(threadIds.flatMap((id) => (id === selected ? [] : [this.loadThread(id)])));
  }

  private navigateToThread(threadId: string): void {
    const thread = this.options.navigation.getState().threadsById[threadId];
    const pathname =
      thread?.isScratch || !thread?.projectId
        ? `/scratch/${encodeURIComponent(threadId)}`
        : `/projects/${encodeURIComponent(thread.projectId)}/threads/${encodeURIComponent(threadId)}`;
    this.options.composition.navigation.navigate({
      pathname,
      search: '',
      hash: '',
    });
  }

  private errorMessage(cause: unknown): string {
    this.options.composition.platform.diagnostics.report({
      capability: 'transport',
      operation: 'thread-data.request',
      error: cause,
    });
    if (cause instanceof NativeApiError && cause.status === 401) this.options.auth.rejectSession();
    if (cause instanceof NativeApiError && cause.status === 403) return 'Access denied';
    return cause instanceof Error ? cause.message : String(cause);
  }

  /**
   * A query of the server's tRPC API (`/api/trpc/<procedure>`): thread lists,
   * detail and messages have no REST route. Unbatched, plain JSON.
   */
  private async query<T>(procedure: string, input: JsonObject): Promise<T> {
    const response = await this.request<{ result: { data: T } }>(
      `/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify(input))}`,
    );
    return response.result.data;
  }

  private request<T>(path: string): Promise<T> {
    return nativeJsonRequest<T>({
      platform: this.options.composition.platform,
      path,
      clientOrigin: this.options.composition.clientOrigin,
    });
  }
}
