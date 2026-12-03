import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';
import { BrowserManager } from '../app/browser';
import type { Profile, Vault } from '../shared/types';

const root = path.resolve('.test-data/browser-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const key = randomBytes(32);
const vault: Vault = {
  encrypt(value) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64'); },
  decrypt(value) { const data = Buffer.from(value, 'base64'); const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); cipher.setAuthTag(data.subarray(12, 28)); return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(); },
};
function profile(name: string, url: string): Profile {
  return { id: randomUUID(), name, group: '', tags: [], platform: 'general', color: '#10b981', notes: '', proxyId: null, extensionIds: [], startupUrls: [url], locale: 'en-US', timezone: 'Asia/Kathmandu', userAgent: '', syncEnabled: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastOpenedAt: null, deletedAt: null, revision: 1, syncRevision: null, syncedAt: null };
}
test('Chromium profiles isolate and persist cookies, restore portable state, load MV3 extensions, and route authenticated proxies', { timeout: 180000 }, async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/download') { res.setHeader('Content-Disposition', 'attachment; filename="orbis-fixture.txt"'); res.end('Persistent download fixture'); return; }
    res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Orbis browser verification</title><h1>Local fixture</h1><a href="/download">Download fixture</a>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port; const url = `http://127.0.0.1:${port}/`;
  const manager = new BrowserManager({ dataDir: root, resourceDir: path.resolve('runtime'), vault, onChange() {}, onClosed: async () => {} });
  const extensionPath = path.join(root, 'fixture-extension'); fs.mkdirSync(extensionPath);
  fs.writeFileSync(path.join(extensionPath, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Orbis Verification', version: '1.0', content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'] }] }));
  fs.writeFileSync(path.join(extensionPath, 'content.js'), 'document.documentElement.dataset.orbisExtension="loaded";');
  const first = profile('First', url), second = profile('Second', url), restored = profile('Restored', url);
  let connectionA: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  let connectionB: typeof connectionA;
  let proxy: http.Server | undefined;
  try {
    const infoA = await manager.start(first, null, [{ id: 'fixture', name: 'Orbis Verification', version: '1.0', description: '', path: extensionPath, permissions: [], manifestVersion: 3, defaultEnabled: false, createdAt: '' }], { headless: true });
    assert.equal(infoA.status, 'running'); assert.ok(infoA.endpoint?.startsWith('ws://127.0.0.1:'));
    connectionA = await chromium.connectOverCDP(infoA.endpoint!, { noDefaults: true }); const contextA = connectionA.contexts()[0]; const pageA = contextA.pages()[0];
    await pageA.waitForFunction(() => document.documentElement.dataset.orbisExtension === 'loaded');
    assert.equal(await pageA.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), 'Asia/Katmandu');
    await pageA.evaluate(() => { document.cookie = 'identity=alpha; max-age=86400; path=/'; localStorage.setItem('workspace', 'alpha'); });
    await pageA.getByRole('link', { name: 'Download fixture' }).click();
    const savedDownload = path.join(root, 'downloads', first.id, 'orbis-fixture.txt');
    // Chromium may still hold the file open (EBUSY on Windows) right after the download finishes.
    const readDownload = () => { try { return fs.readFileSync(savedDownload, 'utf8'); } catch { return null; } };
    for (let i = 0; i < 200 && readDownload() !== 'Persistent download fixture'; i++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(readDownload(), 'Persistent download fixture');
    const infoB = await manager.start(second, null, [], { headless: true });
    connectionB = await chromium.connectOverCDP(infoB.endpoint!); const pageB = connectionB.contexts()[0].pages()[0];
    assert.equal(await pageB.evaluate(() => document.cookie), ''); assert.equal(await pageB.evaluate(() => localStorage.getItem('workspace')), null);
    await pageB.evaluate(() => { document.cookie = 'identity=beta; max-age=86400; path=/'; localStorage.setItem('workspace', 'beta'); });
    const state = await manager.exportState(first.id); assert.equal(state.cookies.find(c => c.name === 'identity')?.value, 'alpha');
    await pageA.evaluate(() => localStorage.clear());
    const cleared = await manager.exportState(first.id);
    assert.ok(!cleared.origins.some(origin => origin.localStorage.some(item => item.name === 'workspace')), 'Cleared origin storage must not resurrect a previous token');
    await pageA.evaluate(() => localStorage.setItem('workspace', 'alpha'));
    await manager.stop(first.id); await manager.stop(second.id);
    assert.equal(fs.readFileSync(savedDownload, 'utf8'), 'Persistent download fixture', 'Downloads survive closing the browser');
    const saved = fs.readFileSync(path.join(root, 'portable-state', `${first.id}.enc`), 'utf8'); assert.ok(!saved.includes('alpha'));
    const reopened = await manager.start(first, null, [], { headless: true });
    connectionA = await chromium.connectOverCDP(reopened.endpoint!);
    assert.ok((await connectionA.contexts()[0].pages()[0].evaluate(() => document.cookie)).includes('identity=alpha'));
    assert.equal(await connectionA.contexts()[0].pages()[0].evaluate(() => localStorage.getItem('workspace')), 'alpha');
    await manager.stop(first.id);
    await manager.importState(first.id, { cookies: [], origins: [] });
    const emptyRestore = await manager.start(first, null, [], { headless: true });
    connectionA = await chromium.connectOverCDP(emptyRestore.endpoint!);
    assert.equal(await connectionA.contexts()[0].pages()[0].evaluate(() => localStorage.getItem('workspace')), null, 'Restoring empty storage must clear old disk storage');
    assert.equal(await connectionA.contexts()[0].pages()[0].evaluate(() => document.cookie), '');
    await manager.stop(first.id);
    await manager.importState(restored.id, state); const restoredInfo = await manager.start(restored, null, [], { headless: true });
    connectionA = await chromium.connectOverCDP(restoredInfo.endpoint!);
    assert.equal(await connectionA.contexts()[0].pages()[0].evaluate(() => localStorage.getItem('workspace')), 'alpha');
    assert.ok((await connectionA.contexts()[0].pages()[0].evaluate(() => document.cookie)).includes('identity=alpha'));
    await manager.stop(restored.id);
    let routed = 0;
    proxy = http.createServer((req, res) => {
      if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('tester:password').toString('base64')) { res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' }); res.end(); return; }
      const destination = new URL(req.url!);
      if (destination.hostname !== '127.0.0.1') { res.writeHead(502); res.end(); return; }
      routed++;
      const upstream = http.request(destination, { method: req.method, headers: { host: destination.host } }, response => { res.writeHead(response.statusCode || 200, response.headers); response.pipe(res); });
      upstream.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(upstream);
    });
    await new Promise<void>(resolve => proxy!.listen(0, '127.0.0.1', resolve));
    const proxyProfile = profile('Proxy', url);
    const proxyRuntime = await manager.start(proxyProfile, { id: 'proxy', name: 'Local auth proxy', protocol: 'http', host: '127.0.0.1', port: (proxy.address() as any).port, username: 'tester', password: 'password', hasPassword: true, createdAt: '', lastCheck: { status: 'unchecked' } }, [], { headless: true });
    connectionA = await chromium.connectOverCDP(proxyRuntime.endpoint!);
    assert.equal(await connectionA.contexts()[0].pages()[0].title(), 'Orbis browser verification'); assert.ok(routed > 0, 'Profile requests must travel through the proxy');
    await manager.stop(proxyProfile.id);
    const direct = profile('Direct close', url); const directInfo = await manager.start(direct, null, [], { headless: true });
    const directBrowser = await chromium.connectOverCDP(directInfo.endpoint!); const directSession = await directBrowser.newBrowserCDPSession();
    await directSession.send('Browser.close');
    for(let i=0;i<200&&manager.getRuntime().find(r=>r.id===direct.id)?.status==='running';i++)await new Promise(r=>setTimeout(r,30));
    await manager.stop(direct.id); // Coalesces with the in-progress close recovery.
    assert.equal(manager.getRuntime().find(r=>r.id===direct.id)?.status,'stopped');
    assert.equal(manager.getRuntime().find(r=>r.id===direct.id)?.error,undefined);
    assert.ok(Array.isArray((await manager.exportState(direct.id)).cookies));
  } finally {
    await manager.closeAll().catch(() => {}); await new Promise<void>(resolve => server.close(() => resolve()));
    if (proxy) { proxy.closeAllConnections(); await new Promise<void>(resolve => proxy!.close(() => resolve())); }
  }
});

test('Stop waits for an older checkpoint, captures final state again, and coalesces concurrent Stop requests', async () => {
  const directory = path.resolve('.test-data/checkpoint-' + randomUUID());
  const id = randomUUID(); let resolveOld!: (value: any) => void; let reads = 0, closes = 0;
  const old = { cookies: [], origins: [{ origin: 'https://fixture.example', localStorage: [{ name: 'state', value: 'old' }] }] };
  const latest = { cookies: [], origins: [{ origin: 'https://fixture.example', localStorage: [{ name: 'state', value: 'latest' }] }] };
  const manager = new BrowserManager({ dataDir: directory, resourceDir: path.resolve('runtime'), vault, onChange() {}, onClosed: async () => {},snapshot:async()=>{reads++;return reads===1?new Promise(resolve=>{resolveOld=resolve;}):latest;} });
  const entry = { runtime: { id, status: 'running' }, closing: false, origins: new Set(['https://fixture.example']), context: { close: async () => { closes++; } } };
  (manager as any).entries.set(id, entry);
  const checkpoint = (manager as any).capture(id, entry);
  const stopping = manager.stop(id); const secondStop = manager.stop(id);
  resolveOld(old); await Promise.all([checkpoint, stopping, secondStop]);
  assert.equal(reads, 2); assert.equal(closes, 1);
  assert.equal((await manager.exportState(id)).origins[0].localStorage[0].value, 'latest');
});
