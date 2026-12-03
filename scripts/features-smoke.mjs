import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { _electron as electron, chromium } from 'playwright-core';
import electronPath from 'electron';

const root = path.resolve('.test-data/features-' + randomUUID());
const cloud = path.join(root, 'shared-encrypted-cloud');
const outputs = path.resolve('docs/qa');
await fs.mkdir(root, { recursive: true }); await fs.mkdir(outputs, { recursive: true });
const results = [], applications = [], rendererErrors = [];
const passed = label => { results.push({ feature: label, status: 'passed' }); console.log('PASS: ' + label); };
const listen = async server => { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return server.address().port; };
const freePort = async () => { const server = net.createServer(); const port = await listen(server); await new Promise(resolve => server.close(resolve)); return port; };
const fixture = http.createServer((req, res) => {
  if(req.url==='/ip-check'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ip:'192.0.2.9',country:'GB',timezone:'Europe/London',loc:'51.5,-0.12'}));return;}
  if (req.url === '/download') { res.setHeader('Content-Disposition', 'attachment; filename="qa-download.txt"'); res.end('Orbis persistent download QA'); return; }
  res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Orbis full feature QA</title><h1>Local fixture</h1><a href="/download">Save QA download</a>');
});
const fixturePort = await listen(fixture), fixtureUrl = `http://127.0.0.1:${fixturePort}/`;
let routed = 0;
const proxy = http.createServer((req, res) => {
  if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('qa-user:qa-proxy-secret').toString('base64')) { res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="QA"' }); res.end(); return; }
  const target = new URL(req.url);
  if (target.hostname !== '127.0.0.1' || Number(target.port) !== fixturePort) { res.writeHead(502); res.end(); return; }
  routed++; const upstream = http.request(target, { headers: { host: target.host } }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
  upstream.on('error', () => { res.writeHead(502); res.end(); }); upstream.end();
});
proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
const proxyPort = await listen(proxy);

async function open(directory) {
  const app = await electron.launch({ executablePath: process.env.ORBIS_EXECUTABLE || electronPath, args: process.env.ORBIS_EXECUTABLE ? [] : ['.'], cwd: path.resolve('.'),
    env: { ...process.env, ORBIS_DATA_DIR: directory, ORBIS_TEST: '1', ORBIS_PROXY_CHECK_URL: fixtureUrl+'ip-check' }, timeout: 45000 });
  applications.push(app); const page = await app.firstWindow();
  page.on('pageerror', error => rendererErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') rendererErrors.push(message.text()); });
  await page.getByRole('heading', { name: /Browser profiles/ }).waitFor();
  const invoke = (command, payload) => page.evaluate(({ command, payload }) => window.orbis.invoke(command, payload), { command, payload });
  const port = await freePort(); await invoke('settings.save', { apiEnabled: true, apiPort: port });
  let token = await invoke('api.token');
  const raw = async (route, method = 'GET', body, auth = token) => {
    const response = await fetch(`http://127.0.0.1:${port}/v1${route}`, { method, headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, value: await response.json() };
  };
  const api = async (route, method, body) => { const result = await raw(route, method, body); assert.ok(result.value.success, JSON.stringify(result)); return result.value.data; };
  const start = async id => { const runtime = await api(`/profiles/${id}/start`, 'POST', { headless: true }); const browser = await chromium.connectOverCDP(runtime.endpoint, { noDefaults: true }); return { browser, context: browser.contexts()[0], page: browser.contexts()[0].pages()[0] }; };
  return { app, page, invoke, api, raw, start, port, directory, rotate: async () => { const previous = token; token = await invoke('api.rotate'); return previous; } };
}
const read = page => page.evaluate(async () => {
  const indexed = await new Promise((resolve, reject) => { const request = indexedDB.open('orbis-qa'); request.onerror = () => reject(request.error); request.onsuccess = () => { const db = request.result; if (!db.objectStoreNames.contains('items')) { db.close(); resolve(null); return; } const get = db.transaction('items').objectStore('items').get('value'); get.onsuccess = () => { resolve(get.result ?? null); db.close(); }; get.onerror = () => reject(get.error); }; });
  return { cookie: document.cookie, storage: localStorage.getItem('orbis-qa'), indexed, extension: document.documentElement.dataset.orbisQaExtension, language: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ua: navigator.userAgent };
});
const write = (page, value) => page.evaluate(async value => {
  document.cookie = `orbis_qa=${value};max-age=86400;path=/`; localStorage.setItem('orbis-qa', value);
  await new Promise((resolve, reject) => { const request = indexedDB.open('orbis-qa', 1); request.onupgradeneeded = () => request.result.createObjectStore('items'); request.onerror = () => reject(request.error); request.onsuccess = () => { const db = request.result; const tx = db.transaction('items', 'readwrite'); tx.objectStore('items').put(value, 'value'); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); }; });
}, value);

try {
  const a = await open(path.join(root, 'device-a')), b = await open(path.join(root, 'device-b'));
  await a.invoke('sync.configure', { provider: 'folder', folder: cloud, passphrase: 'full-feature-qa-passphrase', autoSync: true });
  await b.invoke('sync.configure', { provider: 'folder', folder: cloud, passphrase: 'full-feature-qa-passphrase', autoSync: false });
  assert.equal((await a.api('/health')).status, 'ok'); assert.equal((await a.raw('/health', 'GET', undefined, 'invalid')).status, 401);
  const forbidden = await fetch(`http://127.0.0.1:${a.port}/v1/health`, { headers: { Authorization: 'Bearer ' + await a.invoke('api.token'), Origin: 'https://example.com' } });
  assert.equal(forbidden.status, 403); passed('Local API authentication and browser-origin protection');

  const extensionDir = path.join(root, 'extension-source'); await fs.mkdir(extensionDir);
  await fs.writeFile(path.join(extensionDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Orbis full QA extension', version: '1.0', permissions: ['storage'], content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'] }] }));
  await fs.writeFile(path.join(extensionDir, 'content.js'), 'document.documentElement.dataset.orbisQaExtension="loaded";');
  await a.app.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }); }, extensionDir);
  const extension = await a.invoke('extension.import'); await a.invoke('extension.update', { id: extension.id, defaultEnabled: true });
  await a.page.getByTestId('new-profile').click(); await a.page.getByRole('tab', { name: /Extensions/ }).click();
  assert.equal(await a.page.getByRole('dialog').getByRole('checkbox').isChecked(), true); await a.page.getByRole('button', { name: 'Cancel', exact: true }).click();
  passed('Native extension-folder import, permissions and default selection in new profiles');

  const savedProxy = await a.api('/proxies', 'POST', { name: 'Authenticated QA proxy', host: '127.0.0.1', port: proxyPort, protocol: 'http', username: 'qa-user', password: 'qa-proxy-secret', verify: false });
  assert.equal(savedProxy.hasPassword, true); assert.equal(savedProxy.password, undefined);
  const profile = await a.api('/profiles', 'POST', { name: 'QA · Workspace', group: 'QA group', tags: ['Regression', 'Work'], notes: 'First device', proxyId: savedProxy.id, extensionIds: [extension.id], startupUrls: [fixtureUrl], locale: 'en-GB', timezone: 'Europe/London', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Orbis-QA/0.5.0', syncEnabled: true });
  const first = await a.start(profile.id); await first.page.waitForFunction(() => document.documentElement.dataset.orbisQaExtension === 'loaded');
  await write(first.page, 'alpha'); const initial = await read(first.page);
  assert.ok(initial.cookie.includes('alpha')); assert.equal(initial.storage, 'alpha'); assert.equal(initial.indexed, 'alpha'); assert.equal(initial.language, 'en-GB'); assert.equal(initial.timezone, 'Europe/London'); assert.equal(initial.ua, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Orbis-QA/0.5.0'); assert.ok(routed > 0);
  assert.equal((await a.raw(`/profiles/${profile.id}`, 'PATCH', { name: 'Cannot edit live profile' })).status, 409);
  assert.equal((await a.raw(`/proxies/${savedProxy.id}`, 'PATCH', { host: 'changed.example' })).status, 409);
  await assert.rejects(a.invoke('sync.push', { id: profile.id }), /Stop this profile/);
  passed('Real browser launch, proxy routing, extension execution, locale/timezone/user-agent and running-profile guards');

  const copy = await a.api(`/profiles/${profile.id}/duplicate`, 'POST', {}), second = await a.start(copy.id);
  const isolated = await read(second.page); assert.equal(isolated.cookie, ''); assert.equal(isolated.storage, null); assert.equal(isolated.indexed, null);
  await a.api(`/profiles/${copy.id}/stop`, 'POST', {}); passed('Duplicated configurations have independent cookies, localStorage and IndexedDB');

  await first.page.getByRole('link', { name: 'Save QA download' }).click();
  const download = path.join(a.directory, 'downloads', profile.id, 'qa-download.txt');
  for (let attempt = 0; attempt < 100; attempt++) { if (await fs.readFile(download, 'utf8').catch(() => '') === 'Orbis persistent download QA') break; await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.equal(await fs.readFile(download, 'utf8'), 'Orbis persistent download QA');
  await a.api(`/profiles/${profile.id}/stop`, 'POST', {});
  for (let attempt = 0; attempt < 100 && !(await a.api(`/profiles/${profile.id}`)).syncedAt; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok((await a.api(`/profiles/${profile.id}`)).syncedAt);
  assert.equal(await fs.readFile(download, 'utf8'), 'Orbis persistent download QA');
  const snapshotBytes = await fs.readFile(path.join(cloud, profile.id + '.orbis.json'), 'utf8');
  for (const secret of ['qa-proxy-secret', 'orbis_qa', 'alpha', 'orbisQaExtension']) assert.ok(!snapshotBytes.includes(secret), 'Snapshot leaked ' + secret);
  const disk = await fs.readFile(path.join(a.directory, 'workspace.json'), 'utf8'); assert.ok(!disk.includes('qa-proxy-secret')); assert.ok(!disk.includes(await a.invoke('api.token')));
  passed('Managed Stop captures final state, syncs on close, encrypts secrets and preserves downloads');

  await b.api(`/sync/${profile.id}/pull`, 'POST', {});
  const restoredProfile = await b.api(`/profiles/${profile.id}`), restored = await b.start(profile.id);
  await restored.page.waitForFunction(() => document.documentElement.dataset.orbisQaExtension === 'loaded');
  const restoredState = await read(restored.page);
  assert.equal(restoredState.storage, 'alpha'); assert.equal(restoredState.indexed, 'alpha'); assert.ok(restoredState.cookie.includes('alpha')); assert.equal(restoredState.extension, 'loaded');
  assert.ok(restoredProfile.proxyId); assert.equal((await b.api('/proxies'))[0].hasPassword, true); assert.equal((await b.api('/extensions'))[0].manifestVersion, 3);
  await write(restored.page, 'beta'); await b.api(`/profiles/${profile.id}/stop`, 'POST', {});
  await b.api(`/profiles/${profile.id}`, 'PATCH', { name: 'QA · Updated in cloud' }); await b.api(`/sync/${profile.id}/push`, 'POST', {});
  passed('Two real desktop workspaces restore cookies, localStorage, IndexedDB, proxy credentials and extension files');

  await a.api(`/profiles/${profile.id}`, 'PATCH', { notes: 'Unsynced local note' });
  assert.equal((await a.raw(`/sync/${profile.id}/pull`, 'POST', {})).status, 409);
  await a.api(`/sync/${profile.id}/pull`, 'POST', { preserveLocal: true });
  const localCopy = (await a.api('/profiles')).find(item => item.name === 'QA · Workspace (local copy)'); assert.ok(localCopy); assert.equal(localCopy.syncEnabled, false);
  const oldSession = await a.start(localCopy.id); assert.equal((await read(oldSession.page)).indexed, 'alpha'); await a.api(`/profiles/${localCopy.id}/stop`, 'POST', {});
  const cloudSession = await a.start(profile.id); const current = await read(cloudSession.page); assert.equal(current.indexed, 'beta'); assert.equal(current.storage, 'beta'); assert.ok(current.cookie.includes('beta')); await a.api(`/profiles/${profile.id}/stop`, 'POST', {});
  assert.ok((await fs.readdir(path.join(a.directory, 'restore-backups'))).length);
  passed('Cloud conflicts preserve the dirty local profile/session and restore the newer cloud session with disk backup');

  const exported = path.join(root, 'profile-configurations.json');
  await a.app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, exported);
  await a.invoke('profile.export', { ids: [profile.id] }); const exportedData = JSON.parse(await fs.readFile(exported, 'utf8'));
  assert.equal(exportedData.profiles[0].proxyId, null); assert.deepEqual(exportedData.profiles[0].extensionIds, []);
  await a.app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, exported);
  const importResult = await a.invoke('profile.import'); assert.equal(importResult.imported, 1);
  const imported = (await a.api('/profiles')).find(item => item.id !== profile.id && item.name === 'QA · Updated in cloud'); assert.ok(imported); assert.equal(imported.syncEnabled, false);
  await a.api(`/profiles/${copy.id}`, 'DELETE'); assert.ok((await a.api('/profiles?trash=1')).some(item => item.id === copy.id));
  await assert.rejects(a.invoke('extension.remove', { id: extension.id }), /Unassign/); assert.equal((await a.raw(`/proxies/${savedProxy.id}`, 'DELETE')).status, 400);
  await a.api(`/profiles/${copy.id}/restore`, 'POST', {}); assert.ok((await a.api('/profiles')).some(item => item.id === copy.id));
  passed('Native configuration export/import, fresh imported identities, recoverable Trash and assignment-removal guards');

  const oldToken = await a.rotate(); assert.equal((await a.raw('/health', 'GET', undefined, oldToken)).status, 401); assert.equal((await a.api('/health')).status, 'ok');
  const beforePort = (await a.invoke('bootstrap')).settings.apiPort;
  await assert.rejects(a.invoke('settings.save', { apiPort: fixturePort }), /address already in use|EADDRINUSE/i);
  assert.equal((await a.invoke('bootstrap')).settings.apiPort, beforePort); assert.equal((await a.api('/health')).status, 'ok');
  await a.invoke('settings.save', { theme: 'light' }); await a.page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  const before = await a.invoke('bootstrap');
  await a.app.close(); applications.splice(applications.indexOf(a.app), 1);
  const reopened = await open(a.directory); const persisted = await reopened.invoke('bootstrap');
  assert.equal(persisted.profiles.length, before.profiles.length); assert.equal(persisted.proxies.length, before.proxies.length); assert.equal(persisted.extensions.length, before.extensions.length); assert.equal(persisted.settings.theme, 'light');
  assert.equal(rendererErrors.length, 0, rendererErrors.join('\n'));
  passed('Token rotation, occupied-port rollback, persisted restart and theme preference; no renderer errors');
  await fs.writeFile(path.join(outputs, 'feature-results-0.5.0.json'), JSON.stringify({ version: '0.5.0', checkedAt: new Date().toISOString(), executable: process.env.ORBIS_EXECUTABLE || 'development Electron', isolatedWorkspace: root, results }, null, 2));
  console.log(`PASS: ${results.length} complete feature workflows across two real desktop workspaces.`);
} catch (error) {
  for (let i = 0; i < applications.length; i++) { try { await (await applications[i].firstWindow()).screenshot({ path: path.join(outputs, `feature-failure-${i}.png`), animations: 'disabled' }); } catch {} }
  throw error;
} finally {
  for (const app of applications.reverse()) await app.close().catch(() => {});
  proxy.closeAllConnections(); fixture.closeAllConnections();
  await new Promise(resolve => proxy.close(resolve)); await new Promise(resolve => fixture.close(resolve));
}
