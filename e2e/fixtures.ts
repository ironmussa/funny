import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  test as base,
  expect,
  type Page,
  type APIRequestContext,
  type BrowserContext,
} from '@playwright/test';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface Project {
  id: string;
  name: string;
  path: string;
  color?: string;
  createdAt: string;
}

export interface Thread {
  id: string;
  projectId: string;
  title: string;
  mode: 'local' | 'worktree';
  status: string;
  stage: string;
  provider: string;
  model: string;
  branch?: string;
  createdAt: string;
}

/** The thread fields the helpers change through `threads.update`. */
interface ThreadFieldUpdate {
  archived?: boolean;
  pinned?: boolean;
  stage?: string;
}

/* ------------------------------------------------------------------ */
/*  API helper class                                                   */
/* ------------------------------------------------------------------ */

class ApiHelper {
  constructor(
    private request: APIRequestContext,
    private baseURL: string,
    private token: string,
  ) {}

  private headers() {
    // The server refuses cross-origin writes without an Origin header (403), which
    // made every afterEach cleanup fail silently and leave projects behind.
    return { Authorization: `Bearer ${this.token}`, Origin: this.baseURL };
  }

  async createProject(name: string, repoPath: string): Promise<Project> {
    const res = await this.request.post(`${this.baseURL}/api/projects`, {
      headers: this.headers(),
      data: { name, path: repoPath },
    });
    const body = await res.text();
    expect(
      res.ok(),
      `createProject failed: ${res.status()} path=${repoPath} body=${body}`,
    ).toBeTruthy();
    return JSON.parse(body);
  }

  async deleteProject(id: string): Promise<void> {
    await this.request.delete(`${this.baseURL}/api/projects/${id}`, {
      headers: this.headers(),
    });
  }

  async getProjects(): Promise<Project[]> {
    const res = await this.request.get(`${this.baseURL}/api/projects`, {
      headers: this.headers(),
    });
    return res.json();
  }

  async createIdleThread(
    projectId: string,
    title: string,
    opts?: { prompt?: string; mode?: 'local' | 'worktree'; stage?: string },
  ): Promise<Thread> {
    const res = await this.request.post(`${this.baseURL}/api/threads/idle`, {
      headers: this.headers(),
      data: {
        projectId,
        title,
        mode: opts?.mode ?? 'local',
        prompt: opts?.prompt ?? '',
        stage: opts?.stage ?? 'backlog',
      },
    });
    expect(res.ok(), `createIdleThread failed: ${res.status()}`).toBeTruthy();
    return res.json();
  }

  async deleteThread(id: string): Promise<void> {
    await this.request.delete(`${this.baseURL}/api/threads/${id}`, {
      headers: this.headers(),
    });
  }

  /** Thread field updates have no REST route: the `threads.update` tRPC mutation. */
  private async updateThread(id: string, data: ThreadFieldUpdate): Promise<void> {
    await this.request.post(`${this.baseURL}/api/trpc/threads.update`, {
      headers: this.headers(),
      data: { id, data },
    });
  }

  async archiveThread(id: string): Promise<void> {
    await this.updateThread(id, { archived: true });
  }

  async pinThread(id: string, pinned: boolean): Promise<void> {
    await this.updateThread(id, { pinned });
  }

  async updateThreadStage(id: string, stage: string): Promise<void> {
    await this.updateThread(id, { stage });
  }

  async getThreads(projectId?: string): Promise<Thread[]> {
    // The `threads.list` tRPC query; paginated: { threads, total, hasMore }.
    const input = encodeURIComponent(JSON.stringify(projectId ? { projectId } : {}));
    const res = await this.request.get(`${this.baseURL}/api/trpc/threads.list?input=${input}`, {
      headers: this.headers(),
    });
    const body: { result: { data: { threads: Thread[] } } } = await res.json();
    return body.result.data.threads;
  }

  async getBranches(
    projectId: string,
  ): Promise<{ branches: string[]; defaultBranch: string | null }> {
    const res = await this.request.get(`${this.baseURL}/api/projects/${projectId}/branches`, {
      headers: this.headers(),
    });
    return res.json();
  }
}

/* ------------------------------------------------------------------ */
/*  Temp git repo helper                                               */
/* ------------------------------------------------------------------ */

export function createTempGitRepo(suffix = '', parentDir?: string): string {
  // Project creation intentionally rejects paths outside $HOME (unless an
  // operator configures FUNNY_PROJECT_ROOT). Keep E2E repos in a disposable
  // directory below $HOME so the fixture exercises the authenticated API
  // instead of failing its path-policy guard before a test can begin.
  const tmpBase = parentDir ?? path.join(os.homedir(), '.funny', 'e2e');
  const dir = path.join(tmpBase, `funny-e2e-${Date.now()}${suffix}`);
  fs.mkdirSync(dir, { recursive: true });
  execSync('git init', { cwd: dir, stdio: 'ignore' });
  execSync('git config user.email "test@test.com"', { cwd: dir, stdio: 'ignore' });
  execSync('git config user.name "Test"', { cwd: dir, stdio: 'ignore' });
  // Create an initial commit so branches work
  const readmePath = path.join(dir, 'README.md');
  fs.writeFileSync(readmePath, '# Test Repo\n');
  execSync('git add .', { cwd: dir, stdio: 'ignore' });
  execSync('git commit -m "initial commit"', { cwd: dir, stdio: 'ignore' });
  return dir;
}

export function removeTempDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors on Windows (file locks)
  }
}

/* ------------------------------------------------------------------ */
/*  Bootstrap helper                                                   */
/* ------------------------------------------------------------------ */

type CachedAuth = {
  token: string;
  cookies: Array<{ name: string; value: string; url: string }>;
};

let cachedAuth: CachedAuth | null = null;

function e2eAdminCredentials() {
  const username = process.env.E2E_ADMIN_USERNAME ?? process.env.ADMIN_USERNAME ?? 'admin';
  const password = process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_PASSWORD;
  if (!password) {
    throw new Error('E2E_ADMIN_PASSWORD or ADMIN_PASSWORD must be set for authenticated e2e tests');
  }
  return { username, password };
}

function parseSetCookieHeaders(headers: Array<{ name: string; value: string }>, baseURL: string) {
  return headers.flatMap((header) => {
    if (header.name.toLowerCase() !== 'set-cookie') return [];
    const [pair] = header.value.split(';');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    return name && value ? [{ name, value, url: baseURL }] : [];
  });
}

async function getAdminAuth(request: APIRequestContext, baseURL: string): Promise<CachedAuth> {
  if (cachedAuth) return cachedAuth;

  const { username, password } = e2eAdminCredentials();
  const res = await request.post(`${baseURL}/api/auth/sign-in/username`, {
    data: { username, password },
  });
  expect(res.ok(), `admin sign-in failed: ${res.status()}`).toBeTruthy();
  const body = await res.json();
  expect(body.token, 'admin sign-in response should include bearer token').toBeTruthy();

  const cookies = parseSetCookieHeaders(res.headersArray(), baseURL);
  expect(cookies.length, 'admin sign-in response should include session cookies').toBeGreaterThan(
    0,
  );
  const profileRes = await request.put(`${baseURL}/api/profile`, {
    headers: { Authorization: `Bearer ${body.token}` },
    data: { setupCompleted: true },
  });
  expect(profileRes.ok(), `complete setup failed: ${profileRes.status()}`).toBeTruthy();

  cachedAuth = { token: body.token, cookies };
  return cachedAuth;
}

async function addAdminCookies(
  context: BrowserContext,
  request: APIRequestContext,
  baseURL: string,
) {
  const auth = await getAdminAuth(request, baseURL);
  await context.addCookies(auth.cookies);
}

async function fetchBootstrapMode(request: APIRequestContext, baseURL: string): Promise<string> {
  const maxRetries = 5;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const res = await request.get(`${baseURL}/api/bootstrap`);
    if (res.status() === 429) {
      // Rate limited — wait with exponential backoff then retry
      await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
      continue;
    }
    expect(res.ok(), `bootstrap failed: ${res.status()}`).toBeTruthy();
    const body = await res.json();
    expect(['team', 'standalone']).toContain(body.mode);
    return body.mode;
  }
  throw new Error('fetchBootstrapMode: exhausted retries (429 rate limit)');
}

/* ------------------------------------------------------------------ */
/*  Custom fixtures                                                    */
/* ------------------------------------------------------------------ */

type Fixtures = {
  /** Auth token for API calls */
  authToken: string;
  /** API helper with auth preconfigured */
  api: ApiHelper;
  /** Page already authenticated (token injected via localStorage/cookie) */
  authedPage: Page;
  /** Create a temp git repo, auto-cleaned up after test */
  tempRepo: string;
};

export const test = base.extend<Fixtures>({
  authToken: async ({ request, baseURL }, use) => {
    await fetchBootstrapMode(request, baseURL!);
    const auth = await getAdminAuth(request, baseURL!);
    await use(auth.token);
  },

  api: async ({ request, baseURL, authToken }, use) => {
    const helper = new ApiHelper(request, baseURL!, authToken);
    await use(helper);
  },

  authedPage: async ({ page, baseURL }, use) => {
    await addAdminCookies(page.context(), page.request, baseURL!);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await waitForSidebar(page);
    await use(page);
  },

  // eslint-disable-next-line no-empty-pattern
  tempRepo: async ({}, use) => {
    const dir = createTempGitRepo();
    await use(dir);
    removeTempDir(dir);
  },
});

export { expect };

/* ------------------------------------------------------------------ */
/*  Common helpers for page interactions                               */
/* ------------------------------------------------------------------ */

/** Wait for sidebar to fully load */
export async function waitForSidebar(page: Page) {
  // Wait for either a project item or the "no projects" CTA
  await page
    .locator('[data-testid="app-sidebar-preferences"]')
    .waitFor({ state: 'visible', timeout: 10000 });
}

/** Create a project via API and return it, navigating the page to it */
export async function seedProject(
  api: ApiHelper,
  page: Page,
  repoPath: string,
  name = 'Test Project',
) {
  const project = await api.createProject(name, repoPath);
  await page.reload();
  await waitForSidebar(page);
  return project;
}
