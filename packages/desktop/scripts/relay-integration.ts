import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { ChromeSession } from '@funny/core/chrome';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';

const DESKTOP_DIR = resolve(import.meta.dir, '..');
const HARNESS_OUT = join(DESKTOP_DIR, 'dist', 'relay-harness.js');
const requireFromHere = createRequire(import.meta.url);
const ELECTRON_BIN: string = String(requireFromHere('electron'));

function startFixtureServer(html: string): Promise<{ url: string; close: () => void }> {
  return new Promise((resolveSrv) => {
    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (req.url === '/popup') {
        res.end('<!doctype html><title>Popup</title><h1>Popup tab</h1>');
        return;
      }
      res.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      // SAFETY: `server.address()` returns an AddressInfo object for TCP listeners inside the `listening` callback.
      const addr = server.address() as AddressInfo;
      resolveSrv({ url: `http://127.0.0.1:${addr.port}/`, close: () => server.close() });
    });
  });
}

// fallow-ignore-next-line complexity
async function runIntegration(): Promise<void> {
  // Build the Electron test harness first.
  const buildProc = Bun.spawnSync({
    cmd: [
      process.execPath,
      'build',
      join(DESKTOP_DIR, 'scripts', 'relay-harness.ts'),
      '--target=node',
      '--format=esm',
      '--external=electron',
      `--outfile=${HARNESS_OUT}`,
    ],
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (buildProc.exitCode !== 0) {
    throw new Error('Failed to bundle relay-harness.ts');
  }

  const dataDir = mkdtempSync(join(tmpdir(), 'funny-relay-int-'));
  const frameSrv = await startFixtureServer(
    '<!doctype html><button id="frame-btn" onclick="this.textContent=\'frame clicked\'">In frame</button>',
  );
  const pageSrv = await startFixtureServer(`<!doctype html>
<title>Integration page</title>
<input id="name" placeholder="Name" />
<button id="greet" onclick="document.querySelector('#out').textContent='Hello '+document.querySelector('#name').value">Greet</button>
<div id="out"></div>
<button id="dlg" onclick="alert('hi from page')">Alert</button>
<button id="pop" onclick="window.open('/popup')">Popup</button>
<input id="file" type="file" />
<iframe src="${frameSrv.url}" width="260" height="80"></iframe>
<div style="height:1800px"></div>`);

  const env = { ...process.env, FUNNY_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;

  const electronProc = spawn(ELECTRON_BIN, [HARNESS_OUT], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  electronProc.stderr?.on('data', (chunk: Buffer) => {
    stderrLines.push(chunk.toString('utf8'));
  });
  let endpoint = '';
  let hostTargetId = '';

  // fallow-ignore-next-line complexity
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => rejectReady(new Error('Relay harness timed out')), 25_000);
    electronProc.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (!line) continue;
        stdoutLines.push(line);
        if (line.startsWith('RELAY_ENDPOINT='))
          endpoint = line.slice('RELAY_ENDPOINT='.length).trim();
        if (line.startsWith('HOST_TARGET_ID='))
          hostTargetId = line.slice('HOST_TARGET_ID='.length).trim();
        if (endpoint && hostTargetId) {
          clearTimeout(timer);
          resolveReady();
        }
      }
    });
    electronProc.once('exit', (code) => {
      clearTimeout(timer);
      if (!endpoint) rejectReady(new Error(`Electron harness exited early (${code})`));
    });
  });

  const step = (name: string) => console.log(`[integration] ${name}`);
  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`Assertion failed: ${msg}`);
  };

  try {
    step('waiting for Electron harness');
    await ready;
    step('connectOverCDP');
    const browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0]!;
    step('newPage');
    const page = await context.newPage();

    step('goto + load');
    await page.goto(pageSrv.url);
    await page.waitForLoadState('load');
    const title = await page.title();
    assert(title === 'Integration page', `page title matches (got ${JSON.stringify(title)})`);

    step('UA');
    // User-Agent check (no Electron, no funny, valid Chrome major).
    const ua = await page.evaluate(() => navigator.userAgent);
    assert(ua.includes('Chrome/'), `UA missing Chrome/: ${ua}`);
    assert(!ua.includes('Electron'), `UA leaked Electron: ${ua}`);
    assert(!ua.toLowerCase().includes('funny'), `UA leaked funny: ${ua}`);

    step('ariaSnapshot');
    // Snapshot & actions.
    const snap = await page.locator(':root').ariaSnapshot({ mode: 'ai' });
    assert(snap.includes('[ref='), 'ariaSnapshot includes refs');

    step('fill + click');
    const dims = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    console.log('[integration] viewport dims:', dims);
    await page.locator('#name').fill('funny', { timeout: 4_000 });
    await page.locator('#greet').click({ timeout: 4_000 });
    assert((await page.locator('#out').textContent()) === 'Hello funny', 'fill + click works');

    step('dialog + popup + iframe + upload');
    // Dialog.
    const dialogMsg = new Promise<string>((res) =>
      page.once('dialog', async (d) => {
        res(d.message());
        await d.accept();
      }),
    );
    await page.locator('#dlg').click();
    assert((await dialogMsg) === 'hi from page', 'dialog handled');

    // Popup becomes a tab in same context.
    const popupPromise = context.waitForEvent('page');
    await page.locator('#pop').click();
    const popup = await popupPromise;
    await popup.waitForLoadState('load');
    assert((await popup.title()) === 'Popup', 'popup became embedded tab');
    await popup.close();

    // Cross-origin iframe (OOPIF).
    const frameBtn = page.frameLocator('iframe').locator('#frame-btn');
    await frameBtn.click();
    assert((await frameBtn.textContent()) === 'frame clicked', 'cross-origin iframe click works');

    // Upload.
    await page
      .locator('#file')
      .setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });

    step('background tab screenshot + click');
    // Background tab screenshot + click (when another tab is opened).
    const front = await context.newPage();
    await front.goto(`${pageSrv.url}popup`);
    const bgShot = await page.screenshot({ timeout: 10_000 });
    assert(bgShot.length > 1000, 'background tab screenshot produced PNG bytes');
    await page.locator('#greet').click({ timeout: 5_000 });
    await front.close();

    step('ChromeSession streaming');
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    const pageWsUrl = `${endpoint.replace('http://', 'ws://')}/devtools/page/${targetInfo.targetId}`;
    const chromeSession = new ChromeSession({ targetUrl: pageWsUrl, format: 'jpeg', quality: 50 });
    const framePromise = new Promise<{ data: string }>((resolveFrame, rejectFrame) => {
      const timer = setTimeout(() => rejectFrame(new Error('No ChromeSession frame in 5s')), 5_000);
      chromeSession.once('frame', (frame: { data: string }) => {
        clearTimeout(timer);
        resolveFrame(frame);
      });
    });
    await chromeSession.connect();
    await page.mouse.move(25, 25);
    const frame = await framePromise;
    assert(frame.data.length > 100, 'ChromeSession received screencast frame from relay');
    await chromeSession.disconnect();

    // Ephemeral context cookie isolation.
    const eph = await browser.newContext();
    const ephPage = await eph.newPage();
    await ephPage.goto(pageSrv.url);
    await eph.addCookies([{ name: 'eph', value: '1', url: pageSrv.url }]);
    assert((await eph.cookies()).length === 1, 'ephemeral cookie set');
    assert(
      (await context.cookies(pageSrv.url)).filter((c) => c.name === 'eph').length === 0,
      'ephemeral cookie did not leak to default context',
    );
    await eph.close();

    // Isolation checks: host window never listed, attach refused, Browser.close refused, wrong token 401.
    const browserCdp = await browser.newBrowserCDPSession();
    const { targetInfos } = await browserCdp.send('Target.getTargets');
    assert(
      !targetInfos.some((t) => t.targetId === hostTargetId),
      'host window not in Target.getTargets',
    );

    let hostAttachFailed = false;
    try {
      await browserCdp.send('Target.attachToTarget', { targetId: hostTargetId, flatten: true });
    } catch {
      hostAttachFailed = true;
    }
    assert(hostAttachFailed, 'attaching to host window refused');

    let browserCloseFailed = false;
    try {
      await browserCdp.send('Browser.close');
    } catch {
      browserCloseFailed = true;
    }
    assert(browserCloseFailed, 'Browser.close refused');

    const badWsUrl = `${endpoint.replace(/\/[0-9a-f]{64}$/, `/${'0'.repeat(64)}`).replace('http://', 'ws://')}/devtools/browser`;
    await new Promise<void>((res, rej) => {
      const ws = new WebSocket(badWsUrl);
      ws.once('open', () => rej(new Error('Connected with wrong token')));
      ws.once('error', () => res());
      ws.once('unexpected-response', () => res());
    });

    await page.close();
    await browser.close().catch(() => {});

    const unknown = stdoutLines.filter((l) => l.startsWith('UNKNOWN_METHOD='));
    assert(unknown.length === 0, `Unexpected unknown methods: ${unknown.join(', ')}`);
    console.log('✓ Electron embedded-browser relay integration suite passed');
  } catch (err) {
    console.error('--- Electron stderr ---\n' + stderrLines.join('').slice(-2000));
    throw err;
  } finally {
    electronProc.kill('SIGTERM');
    await new Promise((r) => electronProc.once('exit', r));
    frameSrv.close();
    pageSrv.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

await runIntegration();
