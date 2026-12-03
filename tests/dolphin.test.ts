import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createService } from '../app/service';
import { createDolphinApiServer } from '../app/dolphin-api';
import type { BrowserAdapter, PortableState, ProxyCheck, RuntimeInfo, Vault } from '../shared/types';

const key = randomBytes(32);
function makeVault(): Vault { return { encrypt(value) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64'); }, decrypt(value) { const b = Buffer.from(value, 'base64'), cipher = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); cipher.setAuthTag(b.subarray(12, 28)); return Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString('utf8'); } }; }
class FakeBrowser implements BrowserAdapter {
  runtime: RuntimeInfo[] = []; states = new Map<string, PortableState>(); executable = ''; launches: any[] = []; deleted: string[] = [];
  async start(profile: any, proxy: any, _extensions: any, options: any) { this.launches.push({ profile, proxy, options }); const value: RuntimeInfo = { id: profile.id, status: 'running', debugPort: 45678, endpoint: 'ws://127.0.0.1:45678/devtools/browser/abc-123', startedAt: new Date().toISOString() }; this.runtime.push(value); return value; }
  async stop(id: string) { this.runtime = this.runtime.filter(r => r.id !== id); }
  getRuntime() { return this.runtime; } isRunning(id: string) { return this.runtime.some(r => r.id === id && r.status === 'running'); }
  async exportState(id: string) { return this.states.get(id) ?? { cookies: [], origins: [] }; }
  async importState(id: string, state: PortableState) { this.states.set(id, state); }
  async importLocalStorage(id: string, origins: PortableState['origins']) { const previous = await this.exportState(id); this.states.set(id, { ...previous, origins }); }
  async importCookies(id: string, cookies: any[]) { const previous = await this.exportState(id); this.states.set(id, { ...previous, cookies: [...previous.cookies, ...cookies] }); }
  async deleteData(id: string) { this.deleted.push(id); this.states.delete(id); }
  async checkProxy(): Promise<ProxyCheck> { return { status: 'healthy', latency: 20, ip: '192.0.2.1', country: 'United States', countryCode: 'US', timezone: 'America/New_York', checkedAt: new Date().toISOString() }; }
  getExecutablePath() { return this.executable; } setExecutablePath(value: string) { this.executable = value; }
}
async function fixture(name = 'dolphin-') {
  const root = path.resolve('.test-data'); await fs.mkdir(root, { recursive: true }); const directory = await fs.mkdtemp(path.join(root, name));
  const browser = new FakeBrowser(), vault = makeVault();
  const service = await createService({ dataDir: directory, browser, vault, version: 'test', onChange() {} });
  return { directory, browser, vault, service };
}
function call(port: number, method: string, route: string, body?: any, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, res => { let text = ''; res.on('data', c => text += c); res.on('end', () => resolve({ status: res.statusCode!, json: text ? JSON.parse(text) : null })); });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

test('folders and statuses are records; renames cascade to profiles and history records each change', async () => {
  const f = await fixture();
  assert.deepEqual(f.service.snapshot().statuses!.map(s => s.name), ['New', 'Ready', 'Ban']);
  const folder = await f.service.dispatch('folder.save', { name: 'Ads', icon: '🚀' });
  const profile = await f.service.dispatch('profile.save', { name: 'One', group: 'Ads', status: 'Ready' });
  await f.service.dispatch('folder.save', { id: folder.id, name: 'Campaigns' });
  assert.equal(f.service.snapshot().profiles[0].group, 'Campaigns');
  const ready = f.service.snapshot().statuses!.find(s => s.name === 'Ready')!;
  await f.service.dispatch('status.save', { id: ready.id, name: 'Warm', color: 'orange' });
  assert.equal(f.service.snapshot().profiles[0].status, 'Warm');
  await f.service.dispatch('profile.save', { id: profile.id, group: 'Brand new' });
  assert.ok(f.service.snapshot().folders!.some(x => x.name === 'Brand new'), 'unknown folder names are adopted');
  await f.service.dispatch('profile.pin', { ids: [profile.id], pinned: true });
  assert.equal(f.service.snapshot().profiles[0].pinned, true);
  const history = await f.service.dispatch('profile.history', { id: profile.id });
  assert.ok(history.entries.some((h: any) => /folder “Campaigns” → “Brand new”/.test(h.message)));
  const removed = await f.service.dispatch('folder.remove', { id: f.service.snapshot().folders!.find(x => x.name === 'Brand new')!.id, withProfiles: true });
  assert.equal(removed.movedToTrash, 1); assert.ok(f.service.snapshot().profiles[0].deletedAt);
  await f.service.close();
});

test('global start pages apply to new profiles by type and bookmarks merge at launch', async () => {
  const f = await fixture();
  await f.service.dispatch('homepage.save', { text: 'Google::google.com\nhttps://example.org', scopes: ['google'] });
  await f.service.dispatch('bookmark.save', { name: 'Docs', url: 'docs.example.com', scopes: ['all'] });
  const google = await f.service.dispatch('profile.save', { name: 'G', platform: 'google' });
  assert.deepEqual(google.startupUrls, ['https://google.com/', 'https://example.org/']);
  const other = await f.service.dispatch('profile.save', { name: 'Other', platform: 'tiktok' });
  assert.deepEqual(other.startupUrls, ['https://example.com/']);
  await f.service.dispatch('profile.start', { id: google.id });
  assert.deepEqual(f.browser.launches[0].options.extraBookmarks, [{ name: 'Docs', url: 'https://docs.example.com/' }]);
  await f.service.close();
});

test('profile passwords guard launch, edit and export; three failures block for an hour', async () => {
  const f = await fixture();
  const profile = await f.service.dispatch('profile.save', { name: 'Locked' });
  await f.service.dispatch('profile.password.set', { id: profile.id, password: 'secret-1' });
  assert.equal(f.service.snapshot().profiles[0].locked, false, 'the device that set the password stays unlocked');
  await f.service.dispatch('profile.lock', { id: profile.id });
  assert.equal(f.service.snapshot().profiles[0].locked, true);
  assert.ok(!JSON.stringify(f.service.snapshot()).includes('secret-1'));
  await assert.rejects(f.service.dispatch('profile.start', { id: profile.id }), /protected by a password/);
  await assert.rejects(f.service.dispatch('profile.save', { id: profile.id, name: 'X' }), /protected by a password/);
  await assert.rejects(f.service.dispatch('profile.cookies.export', { id: profile.id }), /protected by a password/);
  await f.service.dispatch('profile.start', { id: profile.id, profilePassword: 'secret-1' });
  await f.service.dispatch('profile.stop', { id: profile.id });
  await f.service.dispatch('profile.lock', { id: profile.id });
  for (let i = 0; i < 2; i++) await assert.rejects(f.service.dispatch('profile.unlock', { id: profile.id, password: 'nope' }), /Incorrect profile password/);
  await assert.rejects(f.service.dispatch('profile.unlock', { id: profile.id, password: 'nope' }), /blocked for 1 hour/);
  await assert.rejects(f.service.dispatch('profile.unlock', { id: profile.id, password: 'secret-1' }), /Try again in/);
  await f.service.close();
});

test('permanent deletion removes browser data, credentials and history', async () => {
  const f = await fixture();
  const profile = await f.service.dispatch('profile.save', { name: 'Gone', accountLogin: 'a', accountPassword: 'b' });
  await assert.rejects(f.service.dispatch('profile.purge', { ids: [profile.id] }), /Move profiles to Trash/);
  await f.service.dispatch('profile.trash', { ids: [profile.id] });
  await f.service.dispatch('trash.empty');
  assert.equal(f.service.snapshot().profiles.length, 0); assert.deepEqual(f.browser.deleted, [profile.id]);
  const disk = await fs.readFile(path.join(f.directory, 'workspace.json'), 'utf8'); assert.ok(!disk.includes(profile.id));
  await f.service.close();
});

test('Dolphin-compatible API: login, profile CRUD with Dolphin fields, start/stop automation and organization routes', async () => {
  const f = await fixture(); const token = f.service.getApiToken();
  const api = await createDolphinApiServer(f.service, { port: 0 });
  try {
    assert.equal((await call(api.port, 'GET', '/browser_profiles')).status, 401);
    assert.equal((await call(api.port, 'POST', '/v1.0/auth/login-with-token', { token: 'wrong' })).status, 401);
    assert.equal((await call(api.port, 'GET', '/browser_profiles', undefined, { Origin: 'https://evil.example' })).status, 403);
    assert.deepEqual((await call(api.port, 'POST', '/v1.0/auth/login-with-token', { token })).json, { success: true });
    assert.equal((await call(api.port, 'GET', '/browser_profiles', undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);

    const status = (await call(api.port, 'POST', '/browser_profiles/statuses', { name: 'Warming', color: 'orange' })).json.data;
    const folder = (await call(api.port, 'POST', '/folders', { name: 'Clients', emoji: '💼' })).json.data;
    const created = await call(api.port, 'POST', '/browser_profiles', {
      name: 'API profile', platform: 'macos', browserType: 'anty', mainWebsite: 'google', tags: ['api'], statusId: status.id, folderId: folder.id,
      useragent: { mode: 'manual', value: 'Mozilla/5.0 (Windows NT 10.0) Chrome/138.0.0.0' }, webrtc: { mode: 'udpDisabled' }, canvas: { mode: 'noise' }, webgl: { mode: 'real' },
      webglInfo: { mode: 'manual', vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      timezone: { mode: 'manual', value: 'Europe/Berlin' }, locale: { mode: 'manual', value: 'de_DE' }, cpu: { mode: 'manual', value: 8 }, memory: { mode: 'manual', value: 16 },
      screen: { mode: 'manual', resolution: '1440x900' }, ports: { mode: 'protect', blacklist: '3389,5900' }, doNotTrack: true, macAddress: { mode: 'random' },
      proxy: { type: 'socks5', host: '203.0.113.5', port: 1080, login: 'u', password: 'p', name: 'Berlin' }, tabs: ['example.com'], notes: { content: 'hello' }, login: 'acc', password: 'pw',
    });
    assert.equal(created.status, 201, JSON.stringify(created.json)); assert.ok(Number.isInteger(created.json.browserProfileId));
    assert.ok(created.json.warnings.some((w: string) => /user agent/.test(w)));
    const id = created.json.browserProfileId;
    const full = (await call(api.port, 'GET', `/browser_profiles/${id}`)).json.data;
    assert.equal(full.name, 'API profile'); assert.equal(full.platform, 'macos'); assert.equal(full.mainWebsite, 'google');
    assert.equal(full.status.name, 'Warming'); assert.equal(full.folder, folder.id); assert.equal(full.webrtc.mode, 'udpDisabled');
    assert.equal(full.timezone.value, 'Europe/Berlin'); assert.equal(full.locale.value, 'de-DE'); assert.equal(full.cpu.value, 8); assert.equal(full.memory.value, 8);
    assert.equal(full.screen.resolution, '1440x900'); assert.equal(full.ports.blacklist, '3389,5900'); assert.equal(full.doNotTrack, true);
    assert.match(full.macAddress.value, /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/); assert.equal(full.proxy.type, 'socks5'); assert.equal(full.login, 'acc');
    assert.deepEqual(full.tabs, ['https://example.com/']); assert.equal(full.notes.content, 'hello');

    const patched = await call(api.port, 'PATCH', `/browser_profiles/${id}`, { name: 'Renamed', proxy: null, statusId: null });
    assert.equal(patched.status, 200); assert.equal(patched.json.data.name, 'Renamed'); assert.equal(patched.json.data.proxy, null); assert.equal(patched.json.data.status, null);
    assert.equal(patched.json.data.timezone.value, 'Europe/Berlin', 'PATCH keeps omitted fields');

    const listed = (await call(api.port, 'GET', `/browser_profiles?limit=10&folders[]=${folder.id}`)).json;
    assert.equal(listed.total, 1); assert.equal(listed.data[0].id, id); assert.equal(listed.current_page, 1);

    const started = await call(api.port, 'GET', `/v1.0/browser_profiles/${id}/start?automation=1&headless=1`);
    assert.deepEqual(started.json, { success: true, automation: { port: 45678, wsEndpoint: '/devtools/browser/abc-123' } });
    assert.equal(f.browser.launches.at(-1).options.headless, true);
    const runs = (await call(api.port, 'POST', '/browser_profiles/runs/statuses', { ids: [id] })).json; assert.equal(runs.data[String(id)].length, 1);
    assert.deepEqual((await call(api.port, 'GET', `/v1.0/browser_profiles/${id}/stop`)).json, { success: true, message: null });

    const cookie = { domain: '.example.com', name: 'sid', value: 'v1', path: '/', expirationDate: 2000000000, secure: true, httpOnly: true, sameSite: 'lax' };
    assert.equal((await call(api.port, 'POST', '/v1.0/cookies/import', { profileId: id, cookies: [cookie], transfer: 0 })).status, 200);
    const exported = (await call(api.port, 'POST', '/v1.0/export-cookies', { browserProfiles: [{ id, name: 'x' }] })).json;
    assert.equal(exported.cookies[0].name, 'sid'); assert.equal(exported.cookies[0].sameSite, 'lax');
    assert.equal((await call(api.port, 'POST', '/v1.0/local-storage/import', { profileId: id, localStorage: [{ domain: 'example.com', data: { a: '1' } }], transfer: 0, plan: 'base' })).status, 200);
    assert.deepEqual((await call(api.port, 'GET', `/v1.0/local-storage/export/${id}`)).json, [{ domain: 'https://example.com', data: { a: '1' } }]);

    const homepage = await call(api.port, 'POST', '/homepages', { data: [{ name: 'Search', url: 'https://duckduckgo.com' }], mainWebsite: ['all'] });
    assert.deepEqual(homepage.json, { successCount: 1, rejectCount: 0 });
    assert.equal((await call(api.port, 'GET', '/homepages')).json.data[0].mainWebsite[0], 'all');
    const proxy = (await call(api.port, 'POST', '/proxy', { type: 'http', host: '198.51.100.1', port: 8080, name: 'P' })).json.data;
    assert.equal((await call(api.port, 'GET', '/proxy')).json.data.some((p: any) => p.id === proxy.id), true);
    await call(api.port, 'PUT', '/browser_profiles/statuses/bulk', { ids: [id], status: { id: status.id } });
    assert.equal(f.service.snapshot().profiles[0].status, 'Warming');
    const fp = (await call(api.port, 'GET', '/fingerprints/fingerprint?platform=windows&browser_type=anty&browser_version=153', undefined, { Authorization: 'Bearer ' + token })).json;
    assert.ok(fp.userAgent.includes('Windows NT')); assert.ok(fp.webgl.unmaskedRenderer.includes('ANGLE'));

    const mass = (await call(api.port, 'POST', '/browser_profiles/mass', { items: [{ name: 'M1', platform: 'windows' }, { name: 'M2', platform: 'linux' }] })).json;
    assert.equal(mass.ids.length, 2);
    assert.equal((await call(api.port, 'DELETE', '/browser_profiles', { ids: mass.ids })).json.movedToBasketCount, 2);
    assert.equal((await call(api.port, 'PATCH', '/browser_profiles/basket/restore', { ids: mass.ids })).json.restoredCount, 2);
    assert.equal((await call(api.port, 'DELETE', `/browser_profiles/${mass.ids[0]}`, { forceDelete: true })).status, 200);
    assert.equal(f.service.snapshot().profiles.length, 2);
    assert.equal((await call(api.port, 'POST', '/browser_profiles/transfer', { ids: [id], username: 'x' })).status, 501);

    const temp = (await call(api.port, 'POST', '/v1.0/browser_profiles/start', { automation: true, headless: true })).json;
    assert.equal(temp.success, true); assert.equal(temp.automation.port, 45678);
    const tempId = f.service.snapshot().profiles.find(p => p.name === 'Temporary profile')!.id;
    await f.browser.stop(tempId); await f.service.dispatch('profile.closed', { id: tempId, snapshotComplete: true });
    assert.ok(!f.service.snapshot().profiles.some(p => p.id === tempId), 'temporary profiles are deleted on close');
  } finally { await api.close(); await f.service.close(); }
});

test('cross-device sync: new profiles download in the background and a newer cloud copy is pulled before launch', async () => {
  const shared = await fs.mkdtemp(path.join(path.resolve('.test-data'), 'shared-'));
  const a = await fixture('device-a-'), b = await fixture('device-b-');
  const connect = (s: any) => s.dispatch('sync.configure', { provider: 'folder', folder: shared, passphrase: 'correct horse battery staple', autoSync: true });
  await connect(a.service); await connect(b.service);
  try {
    await a.service.dispatch('status.save', { name: 'Shared status', color: 'purple' });
    const profile = await a.service.dispatch('profile.save', { name: 'Travels', syncEnabled: true, group: 'Team folder', status: 'Shared status' });
    await a.service.dispatch('profile.password.set', { id: profile.id, password: 'lock-me' });
    await a.service.dispatch('sync.push', { id: profile.id });

    await b.service.dispatch('sync.background');
    const arrived = b.service.snapshot().profiles.find(p => p.id === profile.id)!;
    assert.equal(arrived.name, 'Travels'); assert.equal(arrived.group, 'Team folder'); assert.equal(arrived.locked, true);
    assert.equal(b.service.snapshot().statuses!.find(s => s.name === 'Shared status')?.color, 'purple');

    await a.service.dispatch('profile.save', { id: profile.id, name: 'Travels (edited on A)' });
    await a.service.dispatch('sync.push', { id: profile.id });
    await b.service.dispatch('profile.start', { id: profile.id, profilePassword: 'lock-me' });
    assert.equal(b.service.snapshot().profiles.find(p => p.id === profile.id)!.name, 'Travels (edited on A)', 'launch downloads the newer copy first');
    await assert.rejects(a.service.dispatch('profile.start', { id: profile.id }), /another device/);
    await b.service.dispatch('profile.stop', { id: profile.id });
  } finally { await a.service.close(); await b.service.close(); }
});
