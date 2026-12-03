import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, safeStorage, screen, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserManager } from './browser';
import { createService } from './service';
import { createApiServer } from './api';
import { createDolphinApiServer } from './dolphin-api';
import { createMcpHttpServer, MCP_DEFAULT_PORT, type McpAccess } from './mcp-server';
import type { OrbisService, Settings, Snapshot, Vault } from '../shared/types';

app.setName('Orbis');
if (process.env.ORBIS_DATA_DIR) app.setPath('userData', path.resolve(process.env.ORBIS_DATA_DIR));
const singleInstance = process.env.ORBIS_TEST === '1' || app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
let window: BrowserWindow | null = null;
let service: OrbisService | undefined;
let browser: BrowserManager;
let api: { port: number; close(): Promise<void> } | undefined;
let shutdown = false;
let apiSettings = { enabled: false, port: 0 };
let apiError = '';
let dolphinApi: { port: number; close(): Promise<void> } | undefined;
let dolphinSettings = { enabled: false, port: 0 };
let dolphinError = '';
let mcp: { port: number; close(): Promise<void> } | undefined;
let mcpSettings = { enabled: false, port: 0, access: 'read' as McpAccess };
let mcpError = '';
const commands = new Set(['folder.save', 'folder.remove', 'folder.order', 'folder.attach', 'folder.detach', 'status.save', 'status.remove', 'homepage.save', 'homepage.remove', 'bookmark.save', 'bookmark.remove', 'profile.pin', 'profile.meta', 'profile.history', 'profile.quick', 'profile.password.set', 'profile.password.remove', 'profile.unlock', 'profile.lock', 'profile.purge', 'trash.empty', 'bootstrap','profile.save', 'profile.duplicate', 'profile.trash', 'profile.restore', 'profile.start', 'profile.stop', 'profile.import', 'profile.import.read', 'profile.export', 'profile.credentials', 'profile.mass', 'profile.bulk', 'template.save', 'template.remove', 'profile.storage.export', 'profile.storage.import', 'profile.cookies.import', 'profile.cookies.export', 'proxy.save', 'proxy.import', 'proxy.preview', 'proxy.check', 'proxy.remove', 'proxy.rotate', 'extension.import', 'extension.remove', 'extension.update', 'extension.replace', 'sync.configure', 'sync.choose-folder', 'sync.list', 'sync.push', 'sync.pull', 'sync.all', 'settings.save', 'settings.choose-browser', 'settings.open-data', 'api.token', 'api.rotate', 'robot.start', 'robot.stop', 'job.list', 'job.stop', 'job.clear', 'synchronizer.start', 'synchronizer.stop', 'synchronizer.arrange', 'scenario.save', 'scenario.remove', 'scenario.duplicate', 'scenario.export', 'scenario.import', 'scenario.files', 'scenario.run']);
function changed() { if (window && !window.isDestroyed()) window.webContents.send('orbis:changed'); }
function snapshot(): Snapshot {
  const state = service!.snapshot();
  return { ...state, app: { ...state.app, apiPort: api?.port || state.settings.apiPort, apiRunning: !!api, apiError, dolphinApiPort: dolphinApi?.port || state.settings.dolphinApiPort, dolphinApiRunning: !!dolphinApi, dolphinApiError: dolphinError, mcpPort: mcp?.port || state.settings.mcpPort, mcpRunning: !!mcp, mcpError, browserPath: browser.getExecutablePath(), browserAvailable: !!browser.getExecutablePath() && fs.existsSync(browser.getExecutablePath()) } };
}
async function dispatch(command: string, payload?: any) {
  if (command === 'bootstrap') return snapshot();
  return service!.dispatch(command, payload);
}
const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
function applyZoom(settings: Settings) {
  if (!window || window.isDestroyed()) return;
  const factor = (settings.uiZoom ?? 100) / 100;
  if (Math.abs(window.webContents.getZoomFactor() - factor) > 0.001) window.webContents.setZoomFactor(factor);
}
/** Ctrl+= / Ctrl++ / Ctrl+- / Ctrl+0 (and Ctrl+mouse wheel through Chromium) change the saved interface zoom. */
function zoomShortcut(input: Electron.Input): number | null {
  if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return null;
  const current = service?.snapshot().settings.uiZoom ?? 100;
  const index = ZOOM_STEPS.findIndex(step => step >= current);
  if (['=', '+', 'Add'].includes(input.key) || input.code === 'Equal' || input.code === 'NumpadAdd') return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, (ZOOM_STEPS[index] === current ? index : index - 1) + 1)] ?? 200;
  if (['-', '_', 'Subtract'].includes(input.key) || input.code === 'Minus' || input.code === 'NumpadSubtract') return ZOOM_STEPS[Math.max(0, (index < 0 ? ZOOM_STEPS.length : index) - 1)];
  if (input.key === '0' || input.code === 'Digit0' || input.code === 'Numpad0') return 100;
  return null;
}
async function applySettings(settings: Settings) {
  nativeTheme.themeSource = settings.theme;
  applyZoom(settings);
  if (apiSettings.enabled !== settings.apiEnabled || apiSettings.port !== settings.apiPort) {
    // Bind a replacement before closing the current listener so a rejected port does not silently disable the API.
    let replacement: typeof api;
    if (settings.apiEnabled) {
      const wrapped: OrbisService = { dispatch, snapshot, getApiToken: () => service!.getApiToken(), close: async () => {} };
      replacement = await createApiServer(wrapped, { port: settings.apiPort });
    }
    await api?.close(); api = replacement; apiSettings = { enabled: settings.apiEnabled, port: settings.apiPort }; apiError = '';
  }
  const dolphinEnabled = settings.dolphinApiEnabled === true, dolphinPort = settings.dolphinApiPort ?? 3001;
  if (dolphinSettings.enabled !== dolphinEnabled || dolphinSettings.port !== dolphinPort) {
    // A busy port (for example Dolphin itself on 3001) is reported in the UI instead of failing startup.
    await dolphinApi?.close(); dolphinApi = undefined; dolphinSettings = { enabled: dolphinEnabled, port: dolphinPort }; dolphinError = '';
    if (dolphinEnabled) {
      try { dolphinApi = await createDolphinApiServer(service!, { port: dolphinPort }); }
      catch (error) { dolphinError = `Port ${dolphinPort} is unavailable${error instanceof Error && /EADDRINUSE/.test(error.message) ? ' (another app, such as Dolphin, is using it)' : ''}. Choose another port.`; }
    }
  }
  const mcpEnabled = settings.mcpEnabled === true, mcpPort = settings.mcpPort ?? MCP_DEFAULT_PORT, mcpAccess = settings.mcpAccess ?? 'read';
  if (mcpSettings.enabled !== mcpEnabled || mcpSettings.port !== mcpPort || mcpSettings.access !== mcpAccess) {
    await mcp?.close(); mcp = undefined; mcpSettings = { enabled: mcpEnabled, port: mcpPort, access: mcpAccess }; mcpError = '';
    if (mcpEnabled) {
      try { mcp = await createMcpHttpServer(service!, { port: mcpPort, access: mcpAccess, version: app.getVersion() }); }
      catch (error) { mcpError = `Port ${mcpPort} is unavailable${error instanceof Error && /EADDRINUSE/.test(error.message) ? ' (another app, such as Dolphin, is using it)' : ''}. Choose another port.`; }
    }
  }
  if (process.platform !== 'linux' && process.env.ORBIS_TEST !== '1') app.setLoginItemSettings({ openAtLogin: settings.launchOnStartup, path: process.execPath });
  changed();
}
function validateSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('This request is not from the Orbis workspace.');
  const url = event.senderFrame.url;
  if (process.env.ORBIS_DEV_URL ? !url.startsWith(`${process.env.ORBIS_DEV_URL}/`) : !url.startsWith('file://')) throw new Error('The workspace origin is not trusted.');
}
async function createWindow() {
  window = new BrowserWindow({ width: 1440, height: 920, minWidth: 1000, minHeight: 680, frame: false, title: 'Orbis', backgroundColor: service?.snapshot().settings.theme === 'light' ? '#f6f6f8' : '#09090c', show: false,
    icon: path.join(app.getAppPath(), 'build/icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    const current = window?.webContents.getURL();
    if (url !== current && !(process.env.ORBIS_DEV_URL && url.startsWith(`${process.env.ORBIS_DEV_URL}/`))) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('before-input-event', (event, input) => {
    const zoom = zoomShortcut(input); if (zoom === null) return;
    event.preventDefault();
    if (zoom !== (service?.snapshot().settings.uiZoom ?? 100)) void service?.dispatch('settings.save', { uiZoom: zoom }).catch(() => {});
  });
  // Keep Chromium's own zoom (for example Ctrl+mouse wheel) in sync with the saved setting.
  window.webContents.on('zoom-changed', (_event, direction) => {
    const current = service?.snapshot().settings.uiZoom ?? 100, index = ZOOM_STEPS.indexOf(current);
    const next = direction === 'in' ? ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, (index < 0 ? 5 : index) + 1)] : ZOOM_STEPS[Math.max(0, (index < 0 ? 5 : index) - 1)];
    if (next !== current) void service?.dispatch('settings.save', { uiZoom: next }).catch(() => {});
  });
  const reveal = () => { if (window && !window.isDestroyed() && !window.isVisible()) window.show(); };
  window.once('ready-to-show', reveal);
  // ready-to-show is not always emitted; show the window once the page has loaded in any case.
  window.webContents.once('did-finish-load', () => { if (service) applyZoom(service.snapshot().settings); setTimeout(reveal, 150); });
  window.on('closed', () => { window = null; });
  if (process.env.ORBIS_DEV_URL) await window.loadURL(process.env.ORBIS_DEV_URL);
  else await window.loadFile(path.join(app.getAppPath(), 'dist/index.html'));
}
app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!window && service) void createWindow(); });
app.on('before-quit', event => {
  if (shutdown || !service) return; event.preventDefault(); shutdown = true;
  void (async () => {
    try { await browser.closeAll(); await service!.close(); await api?.close(); await dolphinApi?.close(); await mcp?.close(); }
    catch (error) {
      shutdown = false;
      if (!window) await createWindow();
      window?.show();
      dialog.showErrorBox('Your profile could not be saved', `Orbis is staying open so you can retry. ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    app.quit();
  })();
});

if (singleInstance) void app.whenReady().then(async () => {
  app.setAppUserModelId('app.orbis.browser');
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ label: 'Orbis', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] }, { role: 'editMenu' }, { role: 'viewMenu' }]) : null);
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) throw new Error('Orbis needs your operating system’s secure key storage. Unlock the keychain and restart the app.');
  const vault: Vault = {
    encrypt: value => `os1:${safeStorage.encryptString(value).toString('base64')}`,
    decrypt: value => { if (!value.startsWith('os1:')) throw new Error('Unrecognized secret format.'); return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64')); },
  };
  const dataDir = app.getPath('userData'); fs.mkdirSync(dataDir, { recursive: true });
  let proxyCheckUrls:string[]|undefined;
  if(process.env.ORBIS_TEST==='1'&&process.env.ORBIS_PROXY_CHECK_URL){const fixture=new URL(process.env.ORBIS_PROXY_CHECK_URL);if(fixture.protocol!=='http:'||fixture.hostname!=='127.0.0.1'||fixture.username||fixture.password)throw new Error('Proxy QA fixtures must use local HTTP');proxyCheckUrls=[fixture.href];}
  browser = new BrowserManager({ dataDir,proxyCheckUrls, iconPath: path.join(app.getAppPath(), 'build/icon.ico'), resourceDir: app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'runtime'), vault, onChange: changed, onClosed: async (id, snapshotComplete) => { if (service) await service.dispatch('profile.closed', { id, snapshotComplete }); } });
  service = await createService({ dataDir, vault, browser, version: app.getVersion(), onChange: changed, onSettingsChanged: applySettings,
    chooseDirectory: async title => { const result = await dialog.showOpenDialog({ title, properties: ['openDirectory', 'createDirectory'] }); return result.canceled ? null : result.filePaths[0]; },
    chooseFile: async (title, extensions) => { const result = await dialog.showOpenDialog({ title, properties: ['openFile'], filters: [{ name: 'Supported files', extensions }] }); return result.canceled ? null : result.filePaths[0]; },
    saveFile: async (title, defaultName, data) => { const result = await dialog.showSaveDialog({ title, defaultPath: defaultName, filters: [{ name: 'JSON', extensions: ['json'] }] }); if (result.canceled || !result.filePath) return null; fs.writeFileSync(result.filePath, data, { mode: 0o600 }); return result.filePath; },
    openPath: async target => { const error = await shell.openPath(target); if (error) throw new Error(error); },
    workArea: () => screen.getPrimaryDisplay().workArea,
  });
  try { await applySettings(service.snapshot().settings); }
  catch (error) {
    const settings = service.snapshot().settings; apiSettings = { enabled: settings.apiEnabled, port: settings.apiPort };
    apiError = `The local API could not start: ${error instanceof Error ? error.message : String(error)}. Change its port in Settings.`; console.error(apiError);
  }
  ipcMain.handle('orbis:invoke', async (event, command: string, payload?: any) => {
    validateSender(event); if (!commands.has(command)) throw new Error('Unknown workspace command.');
    if (JSON.stringify(payload ?? null).length > 4 * 1024 * 1024) throw new Error('This request is too large.');
    return dispatch(command, payload);
  });
  ipcMain.handle('orbis:copy', (event, text: unknown) => {
    validateSender(event); if (typeof text !== 'string' || text.length > 100000) throw new Error('Nothing to copy.');
    clipboard.writeText(text);
  });
  ipcMain.on('orbis:window', (event, action: string) => {
    validateSender(event); if (action === 'minimize') window?.minimize();
    else if (action === 'maximize') { if (window?.isMaximized()) window.unmaximize(); else window?.maximize(); }
    else if (action === 'close') window?.close();
  });
  await createWindow();
}).catch(error => { console.error(error); dialog.showErrorBox('Orbis could not start', error instanceof Error ? error.message : String(error)); app.quit(); });
