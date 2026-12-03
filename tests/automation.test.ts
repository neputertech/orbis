import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { BrowserManager } from '../app/browser';
import { JobManager, runCookieRobot } from '../app/automation';
import type { AutomationJob, Profile, Vault } from '../shared/types';
import { defaultFingerprint } from '../shared/fingerprint';

const root = path.resolve('.test-data/automation-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
const key = randomBytes(32);
export const vault: Vault = {
  encrypt(value) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64'); },
  decrypt(value) { const data = Buffer.from(value, 'base64'); const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); cipher.setAuthTag(data.subarray(12, 28)); return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(); },
};
export function profile(name: string): Profile {
  return { id: randomUUID(), name, group: '', tags: [], platform: 'general', color: '#10b981', notes: '', proxyId: null, extensionIds: [], startupUrls: [], locale: 'en-US', timezone: 'UTC', userAgent: '', syncEnabled: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastOpenedAt: null, deletedAt: null, revision: 1, syncRevision: null, syncedAt: null };
}
export async function fixtureSite(handler?: http.RequestListener) {
  const server = http.createServer(handler ?? ((req, res) => {
    const name = (req.url ?? '/').replace(/\W/g, '') || 'home';
    res.setHeader('Set-Cookie', `visited_${name}=1; Max-Age=3600; Path=/`); res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>${name}</title><body style="height:4000px"><img src="/pixel.png"><h1>${name}</h1></body>`);
  }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => new Promise<void>(r => server.close(() => r())) };
}
const finished = async (jobs: JobManager, id: string): Promise<AutomationJob> => { for (;;) { const job = jobs.get(id)!; if (job.status !== 'running') return job; await new Promise(r => setTimeout(r, 100)); } };

test('Cookie Robot visits every site in the profile and keeps the cookies they set', { timeout: 120000 }, async () => {
  const site = await fixtureSite();
  const manager = new BrowserManager({ dataDir: root, resourceDir: path.resolve('runtime'), vault, onChange() {}, onClosed: async () => {} });
  const p = profile('Robot');
  try {
    await manager.start(p, null, [], { headless: true, startUrls: [] });
    const jobs = new JobManager(() => {});
    const job = jobs.start({ kind: 'cookie-robot', profileId: p.id, name: 'robot', total: 3 }, handle => runCookieRobot(manager.getContext(p.id)!, [`${site.url}/alpha`, `${site.url}/beta`, 'http://127.0.0.1:9/unreachable'], { imageless: true, minSeconds: 0, maxSeconds: 0 }, handle));
    const done = await finished(jobs, job.id);
    assert.equal(done.status, 'done', done.error); assert.equal(done.done, 3);
    assert.equal(done.log.filter(l => l.level === 'error').length, 1, 'the unreachable site is logged and skipped');
    const names = (await manager.getContext(p.id)!.cookies()).map(c => c.name).sort();
    assert.deepEqual(names, ['visited_alpha', 'visited_beta']);
    // Stopping ends the run early.
    const slow = jobs.start({ kind: 'cookie-robot', profileId: p.id, name: 'slow', total: 2 }, handle => runCookieRobot(manager.getContext(p.id)!, [`${site.url}/gamma`, `${site.url}/delta`], { imageless: false, minSeconds: 30, maxSeconds: 30 }, handle));
    await new Promise(r => setTimeout(r, 1500)); jobs.stop(slow.id);
    assert.equal((await finished(jobs, slow.id)).status, 'stopped');
    await manager.stop(p.id);
  } finally { await manager.closeAll().catch(() => {}); await site.close(); }
});

test('Synchronizer repeats clicks, typing and navigation from the master in the followers', { timeout: 120000 }, async () => {
  const { Synchronizer } = await import('../app/synchronizer');
  const page = `<!doctype html><title>sync</title><body style="margin:0"><input id="field" style="position:absolute;left:20px;top:20px;width:300px;height:30px"><button id="go" style="position:absolute;left:20px;top:80px;width:120px;height:40px" onclick="this.dataset.clicks=(+(this.dataset.clicks||0))+1">Go</button></body>`;
  const site = await fixtureSite((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(req.url === '/next' ? '<!doctype html><title>next</title><h1>next</h1>' : page); });
  const manager = new BrowserManager({ dataDir: root, resourceDir: path.resolve('runtime'), vault, onChange() {}, onClosed: async () => {} });
  const master = profile('Master'), follower = profile('Follower');
  // The master runs the Orbis native engine so capture is checked next to its fingerprint adapter.
  master.fingerprint = { ...defaultFingerprint(), timezoneMode: 'manual', languageMode: 'manual', geolocationMode: 'real', webrtc: 'disable_udp' } as any;
  try {
    for (const p of [master, follower]) await manager.start(p, null, [], { headless: true, startUrls: [`${site.url}/`] });
    const sync = new Synchronizer(id => manager.getContext(id), () => {});
    await sync.start(master.id, [follower.id]);
    const m = manager.getContext(master.id)!.pages()[0], f = manager.getContext(follower.id)!.pages()[0];
    await m.mouse.click(60, 35); await m.keyboard.type('hello'); await m.mouse.click(60, 100);
    await f.waitForFunction(() => (document.getElementById('field') as HTMLInputElement).value === 'hello', undefined, { timeout: 10000 });
    await f.waitForFunction(() => document.getElementById('go')!.dataset.clicks === '1', undefined, { timeout: 10000 });
    assert.equal(sync.status().running, true); assert.ok(sync.status().events > 0);
    assert.equal(await m.evaluate(() => typeof (window as any).__orbisSyncEmit + typeof (window as any).__orbisSyncInstalled), 'undefinedundefined', 'the capture hook is invisible to the page');
    await m.goto(`${site.url}/next`);
    await f.waitForURL(`${site.url}/next`, { timeout: 15000 });
    await sync.stop(); assert.equal(sync.status().running, false);
    await m.goto(`${site.url}/`); await new Promise(r => setTimeout(r, 2500));
    assert.equal(f.url(), `${site.url}/next`, 'after stopping, followers no longer follow');
  } finally { await manager.closeAll().catch(() => {}); await site.close(); }
});

test('Scenario runner drives a real page: typing, clicks, conditions, loops, files, HTTP and failure handling', { timeout: 150000 }, async () => {
  const { runScenario, spin } = await import('../app/scenario-runner');
  const { validateScenario } = await import('../app/scenario-validate');
  const form = `<!doctype html><title>Form page</title><body style="margin:0">
    <input id="name" style="position:absolute;left:20px;top:20px;width:300px;height:30px">
    <button id="go" style="position:absolute;left:20px;top:70px;width:120px;height:40px" onclick="this.dataset.clicks=(+(this.dataset.clicks||0))+1;document.getElementById('out').textContent='Hello '+document.getElementById('name').value">Go</button>
    <select id="plan" style="position:absolute;left:20px;top:130px"><option value="a">Basic</option><option value="b">Pro</option></select>
    <p id="out" style="position:absolute;left:20px;top:170px"></p></body>`;
  const site = await fixtureSite((req, res) => {
    if (req.url === '/api') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: { token: 'abc123' } })); return; }
    res.setHeader('Content-Type', 'text/html'); res.end(form);
  });
  const filesDir = path.join(root, 'scenario-files'); fs.mkdirSync(filesDir, { recursive: true });
  fs.writeFileSync(path.join(filesDir, 'queue.txt'), 'first-line\nsecond-line\n');
  const manager = new BrowserManager({ dataDir: root, resourceDir: path.resolve('runtime'), vault, onChange() {}, onClosed: async () => {} });
  const p = profile('Scenario');
  const steps: any[] = [
    { type: 'open_url', params: { url: `${site.url}/`, waitUntil: 'load' } },
    { type: 'read_file', params: { file: 'queue.txt', mode: 'next', variable: 'who' } },
    { type: 'type_text', params: { target: 'element', by: 'css', selector: '#name', text: '{{who}}', clear: true, minDelay: 5, maxDelay: 15 } },
    { type: 'loop', params: { mode: 'count', count: 3, max: 10 }, children: [{ type: 'click', params: { by: 'css', selector: '#go' } }] },
    { type: 'get_text', params: { by: 'css', selector: '#out', variable: 'greeting' } },
    { type: 'select_option', params: { by: 'css', selector: '#plan', value: 'Pro' } },
    { type: 'eval_js', params: { code: 'return document.getElementById("plan").value + "|" + document.getElementById("go").dataset.clicks', variable: 'state' } },
    { type: 'click', params: { by: 'css', selector: '#missing', timeout: 1 }, onError: 'continue' },
    { type: 'if', params: { condition: 'element_exists', by: 'css', selector: '#missing' }, children: [{ type: 'set_variable', params: { variable: 'branch', value: 'then' } }], elseChildren: [{ type: 'set_variable', params: { variable: 'branch', value: 'else' } }] },
    { type: 'http_request', params: { method: 'GET', url: `${site.url}/api`, variable: 'token', statusVariable: 'status', jsonPath: 'data.token' } },
    { type: 'spintax', params: { text: '{same|same}', variable: 'spun' } },
    { type: 'write_file', params: { file: 'results.csv', text: '{{profile_name}},{{greeting}},{{state}},{{branch}},{{token}},{{status}},{{spun}}', append: true } },
    { type: 'set_status', params: { status: 'Done' } },
    { type: 'stop', params: { result: 'success', message: 'All good' } },
    { type: 'log', params: { message: 'never reached' } },
  ];
  const scenario = validateScenario({ name: 'Form test', steps });
  const updates: any[] = [];
  try {
    await manager.start(p, null, [], { headless: true, startUrls: [] });
    const jobs = new JobManager(() => {});
    const job = jobs.start({ kind: 'scenario', profileId: p.id, name: 'scenario', total: scenario.steps.length }, handle => runScenario(scenario, { context: manager.getContext(p.id)!, profile: { id: p.id, name: p.name }, filesDir, handle, updateProfile: async change => { updates.push(change); } }));
    const done = await finished(jobs, job.id);
    assert.equal(done.status, 'done', done.error + '\n' + done.log.map(l => l.message).join('\n'));
    assert.equal(fs.readFileSync(path.join(filesDir, 'results.csv'), 'utf8').trim(), 'Scenario,Hello first-line,b|3,else,abc123,200,same');
    assert.equal(fs.readFileSync(path.join(filesDir, 'queue.txt'), 'utf8').trim(), 'second-line', '“next line” mode consumes the line');
    assert.deepEqual(updates, [{ status: 'Done' }]);
    assert.ok(done.log.some(l => l.message.includes('#missing') && l.message.includes('continuing')));
    assert.ok(!done.log.some(l => l.message === 'never reached'));
    // A failing step with the default “stop” ends the run with an error that names the step.
    const failing = validateScenario({ name: 'Fail', steps: [{ type: 'wait_element', params: { by: 'css', selector: '#nope', timeout: 1 } }] });
    const bad = jobs.start({ kind: 'scenario', profileId: p.id, name: 'fail', total: 1 }, handle => runScenario(failing, { context: manager.getContext(p.id)!, profile: { id: p.id, name: p.name }, filesDir, handle, updateProfile: async () => {} }));
    const badDone = await finished(jobs, bad.id);
    assert.equal(badDone.status, 'error'); assert.match(badDone.error!, /Wait for element/);
  } finally { await manager.closeAll().catch(() => {}); await site.close(); }
  assert.match(spin('{a|b} {c|d}'), /^[ab] [cd]$/);
  assert.throws(() => validateScenario({ name: 'x', steps: [{ type: 'rm_rf', params: {} }] }), /Unknown block/);
  assert.throws(() => validateScenario({ name: 'x', steps: [{ type: 'open_url', params: { waitUntil: 'never' } }] }), /valid wait until/);
});
