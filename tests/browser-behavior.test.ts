import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { BrowserManager } from '../app/browser';
import type { Profile } from '../shared/types';

const vault = { encrypt: (s: string) => Buffer.from(s).toString('base64'), decrypt: (s: string) => Buffer.from(s, 'base64').toString() };
function profile(url: string): Profile {
  return { id: randomUUID(), name: 'Behavior', group: '', tags: [], platform: 'general', color: '#10b981', notes: '', proxyId: null, extensionIds: [], startupUrls: [url], locale: 'en-US', timezone: 'UTC', userAgent: '', syncEnabled: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastOpenedAt: null, deletedAt: null, revision: 1, syncRevision: null, syncedAt: null, bookmarks: [{ name: 'Own', url: 'https://own.example/' }] };
}

test('workspace browser behavior: no images, no video, global bookmarks, keep open on last tab, and permanent data deletion', { timeout: 180000 }, async () => {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === '/pixel.png') { res.setHeader('Content-Type', 'image/png'); res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')); return; }
    if (req.url === '/clip.mp4') { res.setHeader('Content-Type', 'video/mp4'); res.end(Buffer.alloc(64)); return; }
    res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Behavior</title><img id="pixel" src="/pixel.png"><video id="clip" src="/clip.mp4" preload="auto"></video>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as any).port}/`;
  const dataDir = path.resolve('.test-data/behavior-' + randomUUID());
  const manager = new BrowserManager({ dataDir, resourceDir: path.resolve('runtime'), vault, onChange() {}, onClosed: async () => {} });
  const p = profile(url);
  let connection: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  try {
    const runtime = await manager.start(p, null, [], { headless: false, disableImages: true, disableVideo: true, keepOpenOnLastTab: true, extraBookmarks: [{ name: 'Docs', url: 'https://docs.example/' }, { name: 'Own duplicate', url: 'https://own.example/' }] });
    connection = await chromium.connectOverCDP(runtime.endpoint!, { noDefaults: true });
    const context = connection.contexts()[0]; const page = context.pages().find(x => x.url() === url) ?? context.pages()[0];
    await page.waitForLoadState('load');
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.equal(await page.evaluate(() => (document.getElementById('pixel') as HTMLImageElement).naturalWidth), 0, 'images are not loaded');
    assert.ok(!requests.includes('/pixel.png'), 'the image is never requested');
    assert.ok(!requests.includes('/clip.mp4'), 'video downloads are blocked');
    const bookmarks = JSON.parse(fs.readFileSync(path.join(dataDir, 'browsers', p.id, 'Default', 'Bookmarks'), 'utf8'));
    const names = bookmarks.roots.bookmark_bar.children.find((n: any) => n.name === 'Orbis').children.map((b: any) => b.name);
    assert.deepEqual(names, ['Own', 'Docs'], 'global bookmarks merge without duplicating URLs');
    await page.close();
    let pages = 0; for (let i = 0; i < 50 && pages === 0; i++) { await new Promise(resolve => setTimeout(resolve, 100)); pages = context.pages().length; }
    assert.ok(pages >= 1, 'closing the last tab opens a blank one');
    assert.equal(manager.isRunning(p.id), true);
    await connection.close(); connection = undefined;
    await manager.stop(p.id);
    await assert.rejects(manager.deleteData('../escape'), /Invalid profile identifier/);
    await manager.deleteData(p.id);
    assert.equal(fs.existsSync(path.join(dataDir, 'browsers', p.id)), false);
    assert.equal(fs.readdirSync(path.join(dataDir, 'portable-state')).some(name => name.startsWith(p.id)), false);
  } finally { await connection?.close().catch(() => {}); await manager.closeAll().catch(() => {}); server.close(); }
});
