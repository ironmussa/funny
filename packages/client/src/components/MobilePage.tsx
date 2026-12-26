import { lazy, Suspense, useEffect, useState } from 'react';

import { ChatView } from '@/components/mobile/ChatView';
import { NewThreadView } from '@/components/mobile/NewThreadView';
import { ProjectListView } from '@/components/mobile/ProjectListView';
import { ProjectSettingsView } from '@/components/mobile/ProjectSettingsView';
import { SearchView } from '@/components/mobile/SearchView';
import { ThreadListView } from '@/components/mobile/ThreadListView';
import { LoadingState } from '@/components/ui/loading-state';
import { Toaster } from '@/components/ui/toast';
import { useProjects } from '@/data/projects/hooks';
import { useMobileNavigation, type MobileView } from '@/hooks/use-mobile-navigation';
import { useMobileViewport } from '@/hooks/use-mobile-viewport';
import { useWS } from '@/hooks/use-ws';
import { TOAST_DURATION } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

const AddProjectView = lazy(() =>
  import('@/components/AddProjectView').then((m) => ({ default: m.AddProjectView })),
);
const PreferencesView = lazy(() =>
  import('@/components/mobile/PreferencesView').then((m) => ({ default: m.PreferencesView })),
);

type MobileNavigation = ReturnType<typeof useMobileNavigation>;

/** The screen the URL names. */
function MobileScreen({ navigation }: { navigation: MobileNavigation }) {
  const { view, setView } = navigation;
  const projects = useProjects();

  switch (view.screen) {
    case 'projects':
      return (
        <ProjectListView
          projects={projects}
          onAddProject={() => setView({ screen: 'addProject' })}
          onSelect={(projectId) => setView({ screen: 'threads', projectId })}
          onSettings={() => setView({ screen: 'preferences' })}
        />
      );
    case 'preferences':
      return (
        <Suspense fallback={<LoadingState />}>
          <PreferencesView onBack={() => setView({ screen: 'projects' })} />
        </Suspense>
      );
    case 'addProject':
      return (
        <Suspense fallback={<LoadingState />}>
          <AddProjectView />
        </Suspense>
      );
    case 'chat':
      return <ChatScreen view={view} setView={setView} />;
    default:
      return (
        <ProjectScreen screen={view.screen} projectId={view.projectId} navigation={navigation} />
      );
  }
}

/** A project's screens: its threads, and what opens from them. */
function ProjectScreen({
  screen,
  projectId,
  navigation,
}: {
  screen: 'threads' | 'search' | 'settings' | 'newThread';
  projectId: string;
  navigation: MobileNavigation;
}) {
  const { setView } = navigation;
  const backToThreads = () => setView({ screen: 'threads', projectId });

  switch (screen) {
    case 'settings':
      return <ProjectSettingsView projectId={projectId} onBack={backToThreads} />;
    case 'search':
      return (
        <SearchView
          projectId={projectId}
          query={navigation.searchQuery}
          onQueryChange={navigation.setSearchQuery}
          caseSensitive={navigation.searchCaseSensitive}
          onCaseSensitiveChange={navigation.setSearchCaseSensitive}
          onBack={backToThreads}
          onSelectThread={(threadId) =>
            setView({ screen: 'chat', projectId, threadId, from: 'search' })
          }
        />
      );
    case 'newThread':
      return (
        <ThreadProvider threadId={null}>
          <NewThreadView
            projectId={projectId}
            onBack={backToThreads}
            onCreated={(threadId) =>
              setView({ screen: 'chat', projectId, threadId, from: 'threads' }, true)
            }
          />
        </ThreadProvider>
      );
    default:
      return (
        <ThreadListView
          projectId={projectId}
          onBack={() => setView({ screen: 'projects' })}
          onSelectThread={(threadId) =>
            setView({ screen: 'chat', projectId, threadId, from: 'threads' })
          }
          onNewThread={() => setView({ screen: 'newThread', projectId })}
          // Fresh search each time the icon is tapped from the thread list.
          onSearch={() => setView({ screen: 'search', projectId })}
          onSettings={() => setView({ screen: 'settings', projectId })}
        />
      );
  }
}

function ChatScreen({
  view,
  setView,
}: {
  view: Extract<MobileView, { screen: 'chat' }>;
  setView: MobileNavigation['setView'];
}) {
  const { threadId, from } = view;
  // A grid link names no project: the loaded thread does, so Back opens its list.
  const loadedProjectId = useThreadStore((s) =>
    s.activeThread?.id === threadId ? s.activeThread.projectId : '',
  );
  const projectId = view.projectId || loadedProjectId;
  const back = () => setView(projectId ? { screen: from, projectId } : { screen: 'projects' });
  return (
    <ThreadProvider threadId={threadId}>
      <ChatView projectId={projectId} threadId={threadId} onBack={back} />
    </ThreadProvider>
  );
}

export function MobilePage() {
  const viewportRef = useMobileViewport();
  const [ready, setReady] = useState(false);
  const navigation = useMobileNavigation(ready);
  const loadProjects = useProjectStore((s) => s.loadProjects);

  useWS();

  useEffect(() => {
    loadProjects().finally(() => setReady(true));
  }, [loadProjects]);

  return (
    <>
      <div
        ref={viewportRef}
        data-testid="mobile-viewport"
        className="bg-background text-foreground fixed inset-x-0 top-0 flex h-dvh min-h-0 flex-col overflow-hidden pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
      >
        {ready ? (
          <MobileScreen navigation={navigation} />
        ) : (
          <LoadingState testId="mobile-page-loading" />
        )}
      </div>
      <Toaster position="top" duration={TOAST_DURATION} />
    </>
  );
}
