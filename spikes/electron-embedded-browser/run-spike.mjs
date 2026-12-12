// Stands in for the runner: launches the Electron app, connects Playwright to
// its relay with connectOverCDP (as browser-host.ts does with headless
// Chromium) and exercises what browser-tools.ts uses. Prints one line per check.

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import electronPath from 'electron';
import { chromium } from 'playwright-core';
import WebSocket from 'ws';

const OUT = process.env.FUNNY_ASSETS_DIR ?? join(import.meta.dirname, 'results');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = async (name, fn) => {
  const t = Date.now();
  try {
    const detail = await Promise.race([
      fn(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out after 20s')), 20_000)),
    ]);
    results.push({ name, ok: true, ms: Date.now() - t, detail });
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t, detail: e.message.split('\n')[0] });
    console.log(`FAIL ${name} — ${e.message.split('\n')[0]}`);
  }
};

// Two local origins: the test page and a cross-origin iframe (an OOPIF).
const serve = (handler) =>
  new Promise((resolve) => {
    const s = createServer(handler).listen(0, '127.0.0.1', () => resolve(s));
  });
const frameServer = await serve((_q, r) => {
  r.setHeader('content-type', 'text/html');
  r.end('<button id="inframe" onclick="this.textContent=\'frame clicked\'">in frame</button>');
});
const framePort = frameServer.address().port;
const pageServer = await serve((q, r) => {
  r.setHeader('content-type', 'text/html');
  if (q.url === '/popup') return r.end('<title>Popup</title><h1>popup page</h1>');
  r.end(`<!doctype html><title>Spike page</title>
  <h1>Embedded browser spike</h1>
  <label>Name <input id="name"></label>
  <button id="greet" onclick="document.querySelector('#out').textContent='Hello '+document.querySelector('#name').value">Greet</button>
  <p id="out"></p>
  <button id="alert" onclick="alert('hi from page')">Alert</button>
  <button id="popup" onclick="window.open('/popup')">Popup</button>
  <input id="file" type="file">
  <iframe src="http://localhost:${framePort}/" style="height:60px"></iframe>`);
});
const pageUrl = `http://127.0.0.1:${pageServer.address().port}/`;

const electron = spawn(electronPath, [import.meta.dirname], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
const lines = [];
const endpoint = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('relay did not start')), 30_000);
  electron.stdout.on('data', (d) => {
    for (const line of String(d).split('\n').filter(Boolean)) {
      lines.push(line);
      const m = line.match(/^RELAY_ENDPOINT=(.*)$/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    }
  });
});
const hostTargetId = () => lines.find((l) => l.startsWith('HOST_WINDOW_TARGET_ID='))?.split('=')[1];

let browser, page;
await check('connectOverCDP to the relay', async () => {
  browser = await chromium.connectOverCDP(endpoint);
  return `${browser.version()}, contexts=${browser.contexts().length}, pages=${browser.contexts()[0]?.pages().length}`;
});
const context = browser?.contexts()[0];

await check('context.newPage() creates a WebContentsView tab', async () => {
  page = await context.newPage();
  return `pages now ${context.pages().length}`;
});
await check('goto + waitForLoadState', async () => {
  await page.goto(pageUrl);
  await page.waitForLoadState('domcontentloaded');
  return await page.title();
});
await check("ariaSnapshot({ mode: 'ai' }) (browser_snapshot)", async () => {
  const snap = await page.ariaSnapshot({ mode: 'ai', timeout: 10_000 });
  if (!snap.includes('[ref=')) throw new Error('no refs in snapshot');
  return `${snap.split('\n').length} lines`;
});
await check('fill + click by locator', async () => {
  await page.locator('#name').fill('funny');
  await page.locator('#greet').click();
  return await page.locator('#out').textContent();
});
await check('mouse.click / keyboard.type at coordinates', async () => {
  const box = await page.locator('#name').boundingBox();
  await page.mouse.click(box.x + 5, box.y + 5, { clickCount: 3 });
  await page.keyboard.type('typed');
  await page.keyboard.press('Enter');
  return await page.locator('#name').inputValue();
});
await check('mouse.wheel', async () => {
  await page.mouse.wheel(0, 200);
  return 'ok';
});
await check('evaluate', async () =>
  String(await page.evaluate(() => navigator.userAgent.slice(0, 60))),
);
await check('dialog (browser_dialog)', async () => {
  const msg = new Promise((res) =>
    page.once('dialog', async (d) => (res(d.message()), d.accept())),
  );
  await page.locator('#alert').click();
  return await msg;
});
await check('popup becomes a tab (window.open)', async () => {
  const popup = context.waitForEvent('page', { timeout: 10_000 });
  await page.locator('#popup').click();
  const p = await popup;
  await p.waitForLoadState();
  const title = await p.title();
  await p.close();
  return title;
});
await check('cross-origin iframe (OOPIF child session)', async () => {
  const frame = page.frameLocator('iframe');
  await frame.locator('#inframe').click();
  return await frame.locator('#inframe').textContent();
});
await check('setInputFiles', async () => {
  await page
    .locator('#file')
    .setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  return String(await page.locator('#file').evaluate((el) => el.files[0]?.name));
});
await check('addInitScript + exposeBinding (page-audio.ts)', async () => {
  await page.exposeBinding('spikeBinding', () => 'from runner');
  await page.addInitScript('window.spikeInit = 42');
  await page.reload();
  return `${await page.evaluate(() => window.spikeInit)} / ${await page.evaluate(() => window.spikeBinding())}`;
});
await check('screenshot', async () => {
  const file = join(OUT, 'electron-spike-page.png');
  writeFileSync(file, await page.screenshot());
  return file;
});
await check(
  'screenshot + snapshot of a BACKGROUND tab (agent works where the user is not looking)',
  async () => {
    const front = await context.newPage(); // the newest tab is the visible one
    await front.goto(pageUrl + 'popup');
    const shot = await page.screenshot({ timeout: 10_000 });
    writeFileSync(join(OUT, 'electron-spike-background-tab.png'), shot);
    await page.locator('#greet').click({ timeout: 5_000 });
    await front.close();
    return `${Math.round(shot.length / 1024)} KB, click ok`;
  },
);
await check('newCDPSession + Target.getTargetInfo (targetIdOf)', async () => {
  const cdp = await context.newCDPSession(page);
  const { targetInfo } = await cdp.send('Target.getTargetInfo');
  return targetInfo.targetId;
});
await check('Page.startScreencast through the relay (streaming fallback)', async () => {
  const cdp = await context.newCDPSession(page);
  const frame = new Promise((res) => cdp.once('Page.screencastFrame', res));
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 50, everyNthFrame: 1 });
  await page.mouse.move(10, 10);
  const f = await Promise.race([
    frame,
    new Promise((_, rej) => setTimeout(() => rej(new Error('no frame in 5s')), 5000)),
  ]);
  await cdp.send('Page.stopScreencast');
  return `${Math.round((f.data.length * 3) / 4 / 1024)} KB frame`;
});
await check('ephemeral browser.newContext() + newPage', async () => {
  const eph = await browser.newContext();
  const p = await eph.newPage();
  await p.goto(pageUrl);
  await eph.addCookies([{ name: 'e', value: '1', url: pageUrl }]);
  const inEph = (await eph.cookies()).length;
  const inDefault = (await context.cookies(pageUrl)).filter((c) => c.name === 'e').length;
  await eph.close();
  return `ephemeral cookies=${inEph}, leaked to default=${inDefault}`;
});
await check('persistent context cookie survives (persist: partition)', async () => {
  await context.addCookies([{ name: 'p', value: '1', url: pageUrl }]);
  return `${(await context.cookies(pageUrl)).length} cookie(s)`;
});

// Isolation: the host window (funny's UI, with the user's session) is not a target.
await check('isolation: host window not listed by Target.getTargets', async () => {
  const cdp = await browser.newBrowserCDPSession();
  const { targetInfos } = await cdp.send('Target.getTargets');
  if (targetInfos.some((t) => t.targetId === hostTargetId()))
    throw new Error('host window is listed!');
  return `${targetInfos.length} targets, none is the host`;
});
await check('isolation: attaching to the host window is refused', async () => {
  const cdp = await browser.newBrowserCDPSession();
  try {
    await cdp.send('Target.attachToTarget', { targetId: hostTargetId(), flatten: true });
  } catch (e) {
    return `refused: ${e.message.split('\n')[0].slice(-60)}`;
  }
  throw new Error('attach to host window succeeded');
});
await check('isolation: wrong token gets 401', async () => {
  const bad =
    endpoint.replace(/\/[0-9a-f]{48}$/, '/' + '0'.repeat(48)).replace('http', 'ws') +
    '/devtools/browser';
  await new Promise((res, rej) => {
    const ws = new WebSocket(bad);
    ws.on('open', () => rej(new Error('connected without the token')));
    ws.on('error', () => res());
    ws.on('unexpected-response', () => res());
  });
  return 'refused';
});

await check('page.close()', async () => {
  await page.close();
  return `pages now ${context.pages().length}`;
});
await browser?.close().catch(() => {});
electron.kill('SIGTERM');
await new Promise((r) => electron.once('exit', r));
const unknown = [
  ...new Set(lines.flatMap((l) => (l.startsWith('UNKNOWN_METHOD=') ? [l.slice(15)] : []))),
];
console.log(`UNKNOWN_METHODS=${JSON.stringify(unknown)}`);
writeFileSync(
  join(import.meta.dirname, 'results.json'),
  JSON.stringify({ results, unknown }, null, 2),
);
frameServer.close();
pageServer.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
