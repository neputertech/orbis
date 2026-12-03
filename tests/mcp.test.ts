import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createService } from '../app/service';
import { createMcpHttpServer, type McpAccess } from '../app/mcp-server';
import type { BrowserAdapter, PortableState, RuntimeInfo, Vault } from '../shared/types';

const key = randomBytes(32);
const vault: Vault = { encrypt(value) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); const b = Buffer.concat([c.update(value, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), b]).toString('base64'); }, decrypt(value) { const b = Buffer.from(value, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } };
class FakeBrowser implements BrowserAdapter {
  runtime: RuntimeInfo[] = []; states = new Map<string, PortableState>(); executable = '';
  async start(profile: any) { const value: RuntimeInfo = { id: profile.id, status: 'running', debugPort: 12345, endpoint: 'ws://127.0.0.1:12345/devtools/browser/x' }; this.runtime.push(value); return value; }
  async stop(id: string) { this.runtime = this.runtime.filter(r => r.id !== id); }
  getRuntime() { return this.runtime; } isRunning(id: string) { return this.runtime.some(r => r.id === id); }
  async exportState(id: string) { return this.states.get(id) ?? { cookies: [], origins: [] }; }
  async importState(id: string, state: PortableState) { this.states.set(id, state); }
  async importCookies(id: string, cookies: any[]) { const p = await this.exportState(id); this.states.set(id, { ...p, cookies: [...p.cookies, ...cookies] }); }
  async checkProxy() { return { status: 'healthy' as const, latency: 5, ip: '192.0.2.7' }; }
  getExecutablePath() { return this.executable; } setExecutablePath(v: string) { this.executable = v; }
}

async function setup(access: McpAccess) {
  await fs.mkdir(path.resolve('.test-data'), { recursive: true }); const dir = await fs.mkdtemp(path.join(path.resolve('.test-data'), 'mcp-'));
  const service = await createService({ dataDir: dir, browser: new FakeBrowser(), vault, version: 'test', onChange() {}, checkSpam: async () => ({ checkedAt: '', listed: [], clean: 8, unavailable: [], total: 8 }) });
  const server = await createMcpHttpServer(service, { port: 0, access, version: 'test' });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${service.getApiToken()}` } } }));
  const call = async (name: string, args: any = {}) => { const r: any = await client.callTool({ name, arguments: args }); const value = JSON.parse(r.content[0].text); if (r.isError) throw new Error(value.error); return value; };
  return { service, server, client, call, close: async () => { await client.close(); await server.close(); await service.close(); } };
}

test('MCP tools manage profiles, and the access level limits which tools exist', { timeout: 60000 }, async () => {
  const t = await setup('write');
  try {
    const names = (await t.client.listTools()).tools.map(x => x.name);
    assert.ok(names.includes('create_profiles') && names.includes('start_profile') && names.includes('run_cookie_robot'));
    assert.ok(!names.includes('delete_profiles'), 'full-control tools are hidden at the write level');
    const created = await t.call('create_profiles', { name: 'Agent', count: 3, os: 'macos', folder: 'Agents', tags: ['ai'] });
    assert.equal(created.created, 3);
    const listed = await t.call('list_profiles', { folder: 'Agents' });
    assert.equal(listed.total, 3, 'copies keep the folder and tags of the first profile');
    const all = await t.call('list_profiles', { query: 'agent' });
    assert.equal(all.total, 3);
    const updated = await t.call('update_profile', { profile: created.ids[0], status: 'Ready', notes: 'from Claude' });
    assert.equal(updated.status, 'Ready'); assert.equal(updated.notes, 'from Claude');
    const started = await t.call('start_profile', { profile: created.ids[0] });
    assert.match(started.cdpEndpoint, /^ws:\/\//);
    const proxy = await t.call('add_proxy', { address: 'socks5://u:p@203.0.113.9:1080', name: 'Agent proxy' });
    assert.ok(proxy.id);
    await assert.rejects(t.call('get_profile', { profile: 'no such profile' }), /No profile/);
  } finally { await t.close(); }
  const read = await setup('read');
  try {
    const names = (await read.client.listTools()).tools.map(x => x.name);
    assert.ok(names.includes('list_profiles')); assert.ok(!names.includes('create_profiles') && !names.includes('start_profile'));
  } finally { await read.close(); }
});

test('the MCP endpoint rejects requests without the token or from a browser origin', async () => {
  const t = await setup('read');
  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const noToken = await fetch(`http://127.0.0.1:${t.server.port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body });
    assert.equal(noToken.status, 401);
    const origin = await fetch(`http://127.0.0.1:${t.server.port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Authorization: `Bearer ${t.service.getApiToken()}` }, body });
    assert.equal(origin.status, 403);
  } finally { await t.close(); }
});
