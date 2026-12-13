import { randomUUID } from 'node:crypto';

import { app, BrowserWindow } from 'electron';
import { z } from 'zod';

import { EmbeddedTabManager } from '../src/embedded-browser/tab-manager.js';
import { CdpRelayServer } from '../src/relay/cdp-relay.js';

const targetInfoSchema = z.object({
  targetInfo: z.object({ targetId: z.string() }).optional(),
});

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

async function run(): Promise<void> {
  await app.whenReady();

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  await win.loadURL('data:text/html;charset=utf-8,<h1>funny host window</h1>');

  win.webContents.debugger.attach('1.3');
  const rawHostInfo = await win.webContents.debugger.sendCommand('Target.getTargetInfo');
  const hostInfo = targetInfoSchema.safeParse(rawHostInfo);
  win.webContents.debugger.detach();

  let relay: CdpRelayServer | null = null;
  let activeTabId: string | null = null;
  const tabManager = new EmbeddedTabManager({
    window: win,
    userId: 'integration-test-user',
    onTabCreated: (tab) => {
      if (activeTabId) tabManager.setTabBounds(activeTabId, null);
      activeTabId = tab.targetId;
      tabManager.setTabBounds(tab.targetId, { x: 0, y: 0, width: 1000, height: 700 });
      relay?.announceTab(tab);
    },
    onTabClosed: (targetId) => relay?.notifyTabDestroyed(targetId),
  });

  const origCreateTab = tabManager.createTab.bind(tabManager);
  tabManager.createTab = async (url, ctxId) => {
    const tab = await origCreateTab(url, ctxId);
    if (activeTabId && activeTabId !== tab.targetId) {
      tabManager.setTabBounds(activeTabId, null);
    }
    activeTabId = tab.targetId;
    tabManager.setTabBounds(tab.targetId, { x: 0, y: 0, width: 1000, height: 700 });
    return tab;
  };

  relay = new CdpRelayServer({
    instanceId: randomUUID(),
    adapter: tabManager,
    dataDir: process.env.FUNNY_DATA_DIR,
    onUnknownMethod: (method) => {
      console.log(`UNKNOWN_METHOD=${method}`);
    },
  });

  const descriptor = await relay.start();
  const initialTab = await tabManager.createTab('about:blank');
  tabManager.setTabBounds(initialTab.targetId, { x: 0, y: 0, width: 1000, height: 700 });
  relay.announceTab(initialTab);

  const hostTargetId = hostInfo.success ? (hostInfo.data.targetInfo?.targetId ?? '') : '';
  console.log(`HOST_TARGET_ID=${hostTargetId}`);
  console.log(`RELAY_ENDPOINT=${descriptor.endpoint}`);

  const shutdown = async () => {
    tabManager.dispose();
    await relay?.close().catch(() => {});
    app.quit();
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

void run();
