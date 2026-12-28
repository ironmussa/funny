import { test, expect, waitForSidebar, seedProject } from './fixtures';

test.describe('2. Sidebar', () => {
  test('2.1 Sidebar renders with navigation icons', async ({ authedPage: page }) => {
    await waitForSidebar(page);

    await expect(page.getByTestId('sidebar-search')).toBeVisible();
    await expect(page.getByTestId('app-sidebar-view-grid')).toBeVisible();
    await expect(page.getByTestId('app-sidebar-more')).toBeVisible();
    await expect(page.getByTestId('sidebar-activity')).toBeVisible();
    await expect(page.getByTestId('app-sidebar-user-menu')).toBeVisible();
  });

  test('2.2 Ctrl+B hides and shows the thread list, not the views', async ({
    authedPage: page,
  }) => {
    await waitForSidebar(page);

    // The views stay reachable in the app toolbar (openspec `composed-views`).
    await page.keyboard.press('Control+b');
    await expect(page.getByTestId('sidebar-sort')).toBeHidden();
    await expect(page.getByTestId('app-sidebar-view-grid')).toBeVisible();
    await expect(page.getByTestId('sidebar-activity')).toBeVisible();

    await page.keyboard.press('Control+b');
    await expect(page.getByTestId('sidebar-sort')).toBeVisible();
  });

  test('2.4 Navigate to /list via search icon', async ({ authedPage: page }) => {
    await waitForSidebar(page);
    await page.getByTestId('sidebar-search').click();
    await expect(page).toHaveURL(/\/list/);
  });

  test('2.5 Kanban opens from the app toolbar', async ({ authedPage: page }) => {
    await waitForSidebar(page);
    await page.getByTestId('app-sidebar-view-kanban').click();
    await expect(page.getByTestId('kanban-sidebar')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('kanban-sidebar')).toHaveCount(0);
  });

  test('2.6 Navigate to /threads', async ({ authedPage: page }) => {
    await waitForSidebar(page);
    await page.getByTestId('app-sidebar-view-grid').click();
    await expect(page).toHaveURL(/\/threads/);
  });

  test('2.7 Navigate to /analytics', async ({ authedPage: page }) => {
    await waitForSidebar(page);
    await page.getByTestId('app-sidebar-more').click();
    await page.getByTestId('app-sidebar-view-analytics').click();
    await expect(page).toHaveURL(/\/analytics/);
  });

  test('2.7b Workflows without one picked project asks for one', async ({ authedPage: page }) => {
    await waitForSidebar(page);
    await page.getByTestId('app-sidebar-view-workflows').click();
    await expect(page).toHaveURL(/\/workflows$/);
    await expect(page.getByTestId('workflows-project-picker')).toBeVisible();
  });

  test('2.8 Add project navigates to /new', async ({ authedPage: page }) => {
    await waitForSidebar(page);
    await page.getByTestId('sidebar-new-project').click();
    await expect(page).toHaveURL(/\/new/);
  });

  test('2.19 Settings gear icon opens dialog', async ({ authedPage: page }) => {
    await waitForSidebar(page);
    await page.getByTestId('app-sidebar-user-menu').click();
    await page.getByTestId('app-sidebar-preferences').click();

    // Settings dialog should open
    await expect(page.getByTestId('settings-dialog-save')).toBeVisible();
    await expect(page.getByTestId('settings-dialog-cancel')).toBeVisible();
  });

  test('2.20 No projects CTA visible when no projects', async ({ authedPage: page, api }) => {
    await waitForSidebar(page);

    // Delete all existing projects first
    const projects = await api.getProjects();
    for (const p of projects) {
      await api.deleteProject(p.id);
    }
    await page.reload();
    await waitForSidebar(page);

    // The "no projects" CTA should be visible
    await expect(page.getByTestId('sidebar-no-projects-cta')).toBeVisible();
  });

  test.describe('with seeded project', () => {
    let projectId: string;
    let repoPath: string;

    test.beforeEach(async ({ api, authedPage: page, tempRepo }) => {
      repoPath = tempRepo;
      const project = await seedProject(api, page, repoPath, `Sidebar-Test-${Date.now()}`);
      projectId = project.id;
    });

    test.afterEach(async ({ api }) => {
      await api.deleteProject(projectId).catch(() => {});
    });

    test('2.9 Project accordion expand/collapse', async ({ authedPage: page }) => {
      const projectItem = page.getByTestId(`project-item-${projectId}`);
      await expect(projectItem).toBeVisible();

      // Click to expand
      await projectItem.click();
      // The "new thread" button should become visible inside the expanded section
      await expect(page.getByTestId(`project-new-thread-${projectId}`)).toBeVisible();
    });

    test('2.10 Project context menu - rename', async ({ authedPage: page }) => {
      // Open the project more-actions menu
      // The actions button only accepts pointer events while the row is hovered.
      await page.getByTestId(`project-item-${projectId}`).hover();
      await page.getByTestId(`project-more-actions-${projectId}`).click();
      await page.getByTestId('project-menu-rename').click();

      // Rename dialog should appear with input
      const input = page.getByTestId('rename-project-input');
      await expect(input).toBeVisible();

      // Clear and type new name
      await input.clear();
      await input.fill('Renamed Project');
      await page.getByTestId('rename-project-confirm').click();

      // Verify the project name changed in the sidebar
      await expect(page.getByText('Renamed Project')).toBeVisible();
    });

    test('2.10b Project rename cancel', async ({ authedPage: page }) => {
      // The actions button only accepts pointer events while the row is hovered.
      await page.getByTestId(`project-item-${projectId}`).hover();
      await page.getByTestId(`project-more-actions-${projectId}`).click();
      await page.getByTestId('project-menu-rename').click();

      const input = page.getByTestId('rename-project-input');
      await expect(input).toBeVisible();

      // Cancel should close without renaming
      await page.getByTestId('rename-project-cancel').click();
      await expect(input).not.toBeVisible();
    });

    test('2.11 Project context menu - delete', async ({ authedPage: page }) => {
      // The actions button only accepts pointer events while the row is hovered.
      await page.getByTestId(`project-item-${projectId}`).hover();
      await page.getByTestId(`project-more-actions-${projectId}`).click();
      await page.getByTestId('project-menu-delete').click();

      // Confirm dialog should appear
      await expect(page.getByTestId('delete-project-confirm')).toBeVisible();
      await expect(page.getByTestId('delete-project-cancel')).toBeVisible();

      // Confirm deletion
      await page.getByTestId('delete-project-confirm').click();

      // Project should no longer be in sidebar
      await expect(page.getByTestId(`project-item-${projectId}`)).not.toBeVisible();
    });

    test('2.11b Project delete cancel', async ({ authedPage: page }) => {
      // The actions button only accepts pointer events while the row is hovered.
      await page.getByTestId(`project-item-${projectId}`).hover();
      await page.getByTestId(`project-more-actions-${projectId}`).click();
      await page.getByTestId('project-menu-delete').click();

      await page.getByTestId('delete-project-cancel').click();

      // Project should still be visible
      await expect(page.getByTestId(`project-item-${projectId}`)).toBeVisible();
    });
  });

  test.describe('with seeded project and thread', () => {
    let projectId: string;
    let threadId: string;

    test.beforeEach(async ({ api, authedPage: page, tempRepo }) => {
      const project = await seedProject(api, page, tempRepo, `Thread-Sidebar-${Date.now()}`);
      projectId = project.id;
      const thread = await api.createIdleThread(projectId, 'Test Thread');
      threadId = thread.id;
      await page.reload();
      await waitForSidebar(page);
    });

    test.afterEach(async ({ api }) => {
      await api.deleteThread(threadId).catch(() => {});
      await api.deleteProject(projectId).catch(() => {});
    });

    test('2.12 Thread click navigates', async ({ authedPage: page }) => {
      // Expand project first
      await page.getByTestId(`project-item-${projectId}`).click();
      await page.waitForTimeout(300);

      // Click thread
      await page.getByTestId(`thread-item-${threadId}`).click();
      await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/threads/${threadId}`));
    });

    test('2.12b Thread context menu - rename', async ({ authedPage: page, api }) => {
      await page.getByTestId(`project-item-${projectId}`).click();
      await page.waitForTimeout(300);

      await page.getByTestId(`thread-item-more-${threadId}`).click();
      await page.getByTestId(`thread-rename-${threadId}`).click();

      const input = page.getByTestId(`thread-rename-input-${threadId}`);
      await expect(input).toBeVisible();
      await input.fill('Renamed Thread');
      await page.getByTestId('thread-rename-confirm').click();

      // Optimistic rename shows at once; the server keeps it.
      await expect(page.getByTestId(`thread-item-${threadId}`)).toContainText('Renamed Thread');
      await expect
        .poll(async () => (await api.getThreads(projectId)).find((t) => t.id === threadId)?.title)
        .toBe('Renamed Thread');
    });

    test('2.13 Thread context menu - archive', async ({ authedPage: page }) => {
      await page.getByTestId(`project-item-${projectId}`).click();
      await page.waitForTimeout(300);

      // Open thread context menu
      await page.getByTestId(`thread-item-more-${threadId}`).click();

      // Click archive option
      await page.getByText('Archive').click();

      // Confirm dialog
      await expect(page.getByTestId('confirm-dialog-confirm')).toBeVisible();
      await page.getByTestId('confirm-dialog-confirm').click();

      // Thread should disappear from sidebar
      await expect(page.getByTestId(`thread-item-${threadId}`)).not.toBeVisible();
    });

    test('2.13b Thread archive cancel', async ({ authedPage: page }) => {
      await page.getByTestId(`project-item-${projectId}`).click();
      await page.waitForTimeout(300);

      await page.getByTestId(`thread-item-more-${threadId}`).click();
      await page.getByText('Archive').click();

      await page.getByTestId('confirm-dialog-cancel').click();

      // Thread should still be visible
      await expect(page.getByTestId(`thread-item-${threadId}`)).toBeVisible();
    });

    test('2.15 Thread context menu - delete', async ({ authedPage: page }) => {
      await page.getByTestId(`project-item-${projectId}`).click();
      await page.waitForTimeout(300);

      await page.getByTestId(`thread-item-more-${threadId}`).click();
      await page.getByText('Delete').click();

      await expect(page.getByTestId('delete-thread-confirm')).toBeVisible();
      await page.getByTestId('delete-thread-confirm').click();

      await expect(page.getByTestId(`thread-item-${threadId}`)).not.toBeVisible();
    });

    test('2.15b Thread delete cancel', async ({ authedPage: page }) => {
      await page.getByTestId(`project-item-${projectId}`).click();
      await page.waitForTimeout(300);

      await page.getByTestId(`thread-item-more-${threadId}`).click();
      await page.getByText('Delete').click();

      await page.getByTestId('delete-thread-cancel').click();

      await expect(page.getByTestId(`thread-item-${threadId}`)).toBeVisible();
    });
  });
});
