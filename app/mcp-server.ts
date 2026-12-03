import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { OrbisService, Profile, Snapshot } from '../shared/types';

export type McpAccess = 'read' | 'write' | 'full';
export const MCP_DEFAULT_PORT = 28771;
const RANK: Record<McpAccess, number> = { read: 0, write: 1, full: 2 };

function profileSummary(p: Profile, data: Snapshot) {
  const runtime = data.runtime.find(r => r.id === p.id);
  return {
    id: p.id, name: p.name, folder: p.group || null, status: p.status || null, tags: p.tags, type: p.platform,
    proxy: p.proxyId ? data.proxies.find(x => x.id === p.proxyId)?.name ?? 'missing proxy' : null,
    browser: p.fingerprint?.enabled ? `Orbis native · ${p.fingerprint.os}` : 'Standard Chromium',
    running: runtime?.status === 'running', locked: !!p.locked, pinned: !!p.pinned, inTrash: !!p.deletedAt,
    notes: p.notes.slice(0, 500), startPages: p.startupUrls, lastOpenedAt: p.lastOpenedAt, createdAt: p.createdAt,
  };
}
const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value ?? null, null, 2) }] });

/** Builds the MCP tool set over the Orbis service. Tools above the access level are not registered. */
export function buildMcpServer(service: OrbisService, access: McpAccess, version: string): McpServer {
  const server = new McpServer({ name: 'orbis', version }, { instructions: 'Orbis is an antidetect browser that manages independent browser profiles (each with its own fingerprint, proxy, cookies and extensions). Use list_profiles to find profile IDs. start_profile returns a Chrome DevTools Protocol endpoint for Playwright or Puppeteer.' });
  const allow = (level: McpAccess) => RANK[access] >= RANK[level];
  const call = async (command: string, payload?: any) => service.dispatch(command, payload);
  const tool = (level: McpAccess, name: string, description: string, shape: z.ZodRawShape, run: (args: any) => Promise<unknown>, readOnly = level === 'read') => {
    if (!allow(level)) return;
    server.registerTool(name, { description, inputSchema: shape, annotations: { readOnlyHint: readOnly, destructiveHint: level === 'full' } }, async (args: any) => {
      try { return json(await run(args)); }
      catch (error: any) { return { ...json({ error: String(error?.message ?? error) }), isError: true }; }
    });
  };
  const resolveProfile = (ref: string): Profile => {
    const data = service.snapshot(); const p = data.profiles.find(x => x.id === ref) ?? data.profiles.find(x => !x.deletedAt && x.name.toLowerCase() === ref.toLowerCase());
    if (!p) throw new Error(`No profile with ID or name “${ref}”. Use list_profiles.`); return p;
  };
  const profileRef = z.string().describe('Profile ID (or exact profile name)');

  // ---- Read ----
  tool('read', 'list_profiles', 'List browser profiles with their folder, status, tags, proxy and running state. Filter with query (matches name, tags and notes), folder, status or tag.', {
    query: z.string().optional(), folder: z.string().optional(), status: z.string().optional(), tag: z.string().optional(), includeTrash: z.boolean().optional(), limit: z.number().int().min(1).max(1000).optional(),
  }, async ({ query, folder, status, tag, includeTrash, limit }) => {
    const data = service.snapshot(); const q = (query ?? '').toLowerCase();
    const rows = data.profiles.filter(p => (includeTrash || !p.deletedAt) && (!q || `${p.name} ${p.tags.join(' ')} ${p.notes}`.toLowerCase().includes(q)) && (folder === undefined || p.group === folder) && (status === undefined || p.status === status) && (!tag || p.tags.includes(tag)));
    return { total: rows.length, profiles: rows.slice(0, limit ?? 200).map(p => profileSummary(p, data)) };
  });
  tool('read', 'get_profile', 'Get one profile with its full configuration (fingerprint summary, extensions, bookmarks, start pages).', { profile: profileRef }, async ({ profile }) => {
    const data = service.snapshot(); const p = resolveProfile(profile);
    return { ...profileSummary(p, data), extensions: p.extensionIds.map(id => data.extensions.find(e => e.id === id)?.name ?? id), bookmarks: p.bookmarks ?? [], locale: p.locale, timezone: p.timezone, fingerprint: p.fingerprint ? { enabled: p.fingerprint.enabled, os: p.fingerprint.os, cpu: p.fingerprint.cpu, screen: `${p.fingerprint.screenWidth}x${p.fingerprint.screenHeight}`, webrtc: p.fingerprint.webrtc, timezone: p.fingerprint.timezoneMode, language: p.fingerprint.languageMode } : null, runtime: data.runtime.find(r => r.id === p.id) ?? null };
  });
  tool('read', 'profile_history', 'The history of one profile: launches, edits, cookie imports, proxy and status changes.', { profile: profileRef }, async ({ profile }) => call('profile.history', { id: resolveProfile(profile).id }));
  tool('read', 'list_proxies', 'List saved proxies with their last check (exit IP, location, latency, spam-list presence) and how many profiles use each.', {}, async () => {
    const data = service.snapshot();
    return data.proxies.map(p => ({ id: p.id, name: p.name, type: p.protocol, address: `${p.host}:${p.port}`, authenticated: !!p.username, check: p.lastCheck, profiles: data.profiles.filter(x => x.proxyId === p.id && !x.deletedAt).length }));
  });
  tool('read', 'list_folders', 'List folders.', {}, async () => service.snapshot().folders ?? []);
  tool('read', 'list_statuses', 'List profile statuses (name and color).', {}, async () => service.snapshot().statuses ?? []);
  tool('read', 'list_tags', 'List every tag used by profiles, with counts.', {}, async () => { const counts = new Map<string, number>(); for (const p of service.snapshot().profiles.filter(p => !p.deletedAt)) for (const t of p.tags) counts.set(t, (counts.get(t) ?? 0) + 1); return [...counts].map(([tag, profiles]) => ({ tag, profiles })); });
  tool('read', 'list_extensions', 'List extensions in the library.', {}, async () => service.snapshot().extensions.map(e => ({ id: e.id, name: e.name, version: e.version, newProfiles: e.defaultEnabled })));
  tool('read', 'list_scenarios', 'List saved scenarios (automations built in the scenario builder) with their steps summarized.', {}, async () => (service.snapshot().scenarios ?? []).map(s => ({ id: s.id, name: s.name, description: s.description, variables: s.variables, steps: s.steps.length })));
  tool('read', 'list_runs', 'List Cookie Robot and scenario runs with progress and the latest log lines.', {}, async () => (service.snapshot().jobs ?? []).map(j => ({ ...j, log: j.log.slice(-20) })));

  // ---- Read and write ----
  tool('write', 'create_profiles', 'Create 1–100 profiles with independent random fingerprints.', {
    name: z.string().min(1).max(140), count: z.number().int().min(1).max(100).optional(), os: z.enum(['windows', 'macos', 'linux']).optional(),
    folder: z.string().optional(), tags: z.array(z.string()).optional(), status: z.string().optional(), proxy: z.string().optional().describe('Proxy ID'), startPages: z.array(z.string()).optional(), notes: z.string().optional(),
  }, async ({ name, count, os, folder, tags, status, proxy, startPages, notes }) => {
    const base: any = await call('profile.quick', { os: os ?? 'windows', name });
    const changes = { ...(folder !== undefined ? { group: folder } : {}), ...(tags ? { tags } : {}), ...(status !== undefined ? { status } : {}), ...(proxy !== undefined ? { proxyId: proxy || null } : {}), ...(startPages ? { startupUrls: startPages } : {}), ...(notes !== undefined ? { notes } : {}) };
    if (Object.keys(changes).length) await call('profile.save', { id: base.id, ...changes });
    const ids = [base.id];
    if ((count ?? 1) > 1) { const copies: any = await call('profile.duplicate', { id: base.id, count: count! - 1, randomizeFingerprint: true, name }); ids.push(...(copies.ids ?? [copies.id])); }
    return { created: ids.length, ids };
  });
  tool('write', 'update_profile', 'Change a profile’s name, notes, tags, status, folder, proxy or start pages. The profile must be stopped for a proxy or start-page change.', {
    profile: profileRef, name: z.string().optional(), notes: z.string().optional(), tags: z.array(z.string()).optional(), status: z.string().optional(), folder: z.string().optional(), proxy: z.string().nullable().optional().describe('Proxy ID, or null for a direct connection'), startPages: z.array(z.string()).optional(), pinned: z.boolean().optional(),
  }, async ({ profile, name, notes, tags, status, folder, proxy, startPages, pinned }) => {
    const p = resolveProfile(profile);
    const changes = { ...(name !== undefined ? { name } : {}), ...(notes !== undefined ? { notes } : {}), ...(tags ? { tags } : {}), ...(status !== undefined ? { status } : {}), ...(folder !== undefined ? { group: folder } : {}), ...(proxy !== undefined ? { proxyId: proxy } : {}), ...(startPages ? { startupUrls: startPages } : {}) };
    let result: any = p;
    // Status, notes, tags and proxy go through the inline-edit command, which also works while the browser runs (except proxy).
    const metaOnly = Object.keys(changes).every(k => ['status', 'notes', 'tags', 'proxyId'].includes(k));
    if (Object.keys(changes).length) result = await call(metaOnly ? 'profile.meta' : 'profile.save', { id: p.id, ...changes });
    if (pinned !== undefined) await call('profile.pin', { ids: [p.id], pinned });
    return profileSummary({ ...result, pinned: pinned ?? result.pinned }, service.snapshot());
  });
  tool('write', 'start_profile', 'Open a profile’s browser. Returns a Chrome DevTools Protocol WebSocket endpoint for Playwright (connectOverCDP) or Puppeteer (connect).', { profile: profileRef, headless: z.boolean().optional() }, async ({ profile, headless }) => {
    const runtime: any = await call('profile.start', { id: resolveProfile(profile).id, headless: headless === true }); return { status: runtime.status, cdpEndpoint: runtime.endpoint, debugPort: runtime.debugPort };
  }, false);
  tool('write', 'stop_profile', 'Close a profile’s browser and save its session.', { profile: profileRef }, async ({ profile }) => call('profile.stop', { id: resolveProfile(profile).id }), false);
  tool('write', 'add_proxy', 'Save a proxy from an address such as host:port:user:pass or socks5://user:pass@host:port (ssh:// is supported too). It is checked automatically.', { address: z.string(), name: z.string().optional() }, async ({ address, name }) => {
    const result: any = await call('proxy.import', { text: address, verify: true }); const id = result.ids?.[0];
    if (id && name) await call('proxy.save', { id, name }); return { id, imported: result.imported, skippedAsDuplicate: result.skipped > 0 };
  });
  tool('write', 'check_proxy', 'Check a saved proxy: exit IP, location, latency and spam-list presence.', { proxy: z.string().describe('Proxy ID') }, async ({ proxy }) => call('proxy.check', { id: proxy }), false);
  tool('write', 'rotate_proxy_ip', 'Request a new IP from the proxy provider (needs a saved rotation URL), then recheck the proxy.', { proxy: z.string().describe('Proxy ID') }, async ({ proxy }) => call('proxy.rotate', { id: proxy }), false);
  tool('write', 'create_folder', 'Create a folder.', { name: z.string().min(1).max(100), icon: z.string().max(8).optional() }, async ({ name, icon }) => call('folder.save', { name, icon }));
  tool('write', 'create_status', 'Create a profile status.', { name: z.string().min(1).max(60), color: z.enum(['red', 'orange', 'purple', 'green', 'blue']).optional() }, async ({ name, color }) => call('status.save', { name, color }));
  tool('write', 'bulk_update_profiles', 'Set the status, folder, tags or proxy of many profiles at once (all must be stopped). proxy "random" picks a random working proxy for each.', {
    profiles: z.array(profileRef).min(1).max(1000), status: z.string().optional(), folder: z.string().optional(), tags: z.array(z.string()).optional(), proxy: z.string().nullable().optional(),
  }, async ({ profiles, status, folder, tags, proxy }) => {
    const changes = { ...(status !== undefined ? { status } : {}), ...(folder !== undefined ? { group: folder } : {}), ...(tags ? { tags } : {}), ...(proxy !== undefined ? { proxyId: proxy } : {}) };
    return call('profile.bulk', { ids: profiles.map((p: string) => resolveProfile(p).id), changes });
  });
  tool('write', 'run_cookie_robot', 'Warm up profiles: visit a list of sites in each profile’s own browser so the sites set cookies. Runs in the background; follow it with list_runs.', {
    profiles: z.array(profileRef).min(1).max(100), urls: z.array(z.string()).min(1).max(500), headless: z.boolean().optional(), imageless: z.boolean().optional(), minSeconds: z.number().int().min(0).max(300).optional(), maxSeconds: z.number().int().min(0).max(300).optional(),
  }, async ({ profiles, urls, headless, imageless, minSeconds, maxSeconds }) => {
    const runs = []; for (const ref of profiles) runs.push(await call('robot.start', { id: resolveProfile(ref).id, urls, headless, imageless, minSeconds, maxSeconds }));
    return runs.map((j: any) => ({ runId: j.id, profileId: j.profileId, total: j.total }));
  }, false);
  tool('write', 'run_scenario', 'Run a saved scenario (from list_scenarios) in one or more profiles. Runs in the background; follow it with list_runs.', {
    scenario: z.string().describe('Scenario ID or exact name'), profiles: z.array(profileRef).min(1).max(500), headless: z.boolean().optional(), concurrency: z.number().int().min(1).max(20).optional(), variables: z.record(z.string(), z.string()).optional(),
  }, async ({ scenario, profiles, headless, concurrency, variables }) => {
    const list = service.snapshot().scenarios ?? []; const found = list.find(s => s.id === scenario) ?? list.find(s => s.name.toLowerCase() === scenario.toLowerCase());
    if (!found) throw new Error(`No scenario “${scenario}”. Use list_scenarios.`);
    const runs: any = await call('scenario.run', { id: found.id, profileIds: profiles.map((p: string) => resolveProfile(p).id), headless, concurrency, variables });
    return runs.map((j: any) => ({ runId: j.id, profileId: j.profileId }));
  }, false);
  tool('write', 'stop_run', 'Stop a running Cookie Robot or scenario run.', { run: z.string().describe('Run ID from list_runs') }, async ({ run }) => call('job.stop', { id: run }), false);

  // ---- Full control ----
  tool('full', 'delete_profiles', 'Move profiles to Trash, or delete them permanently with their browser data.', { profiles: z.array(profileRef).min(1).max(1000), permanent: z.boolean().optional() }, async ({ profiles, permanent }) => {
    const ids = profiles.map((p: string) => resolveProfile(p).id);
    if (permanent) return call('profile.purge', { ids, force: true });
    await call('profile.trash', { ids }); return { movedToTrash: ids.length };
  });
  tool('full', 'export_cookies', 'Export a profile’s cookies as JSON.', { profile: profileRef }, async ({ profile }) => { const result: any = await call('profile.cookies.export', { id: resolveProfile(profile).id }); return { count: result.count, cookies: result.cookies }; });
  tool('full', 'import_cookies', 'Import cookies (a JSON array, Netscape cookies.txt or name=value lines) into a stopped profile.', { profile: profileRef, cookies: z.string() }, async ({ profile, cookies }) => call('profile.cookies.import', { id: resolveProfile(profile).id, text: cookies }));
  tool('full', 'delete_proxy', 'Delete a saved proxy that no profile uses.', { proxy: z.string().describe('Proxy ID') }, async ({ proxy }) => call('proxy.remove', { id: proxy }));
  return server;
}

/** Serves MCP over Streamable HTTP on loopback, authenticated with the Orbis API token. */
export async function createMcpHttpServer(service: OrbisService, options: { port: number; access: McpAccess; version: string }): Promise<{ port: number; close(): Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    const fail = (status: number, message: string) => { if (!res.headersSent) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null })); } };
    try {
      if (req.headers.origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin)) return fail(403, 'Browser origins are not allowed');
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return fail(403, 'Use the loopback address');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/mcp') return fail(404, 'The MCP endpoint is /mcp');
      const expected = Buffer.from('Bearer ' + service.getApiToken()), actual = Buffer.from(req.headers.authorization ?? '');
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return fail(401, 'Send the Orbis API token as “Authorization: Bearer <token>”');
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 8 * 1024 * 1024) return fail(413, 'Request too large'); chunks.push(Buffer.from(chunk)); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
      // Stateless: a fresh server and transport per request.
      const mcp = buildMcpServer(service, options.access, options.version);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { void transport.close(); void mcp.close(); });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error: any) { fail(error instanceof SyntaxError ? 400 : 500, error instanceof SyntaxError ? 'Invalid JSON' : String(error?.message ?? error)); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port, '127.0.0.1', () => resolve()); });
  return { port: (server.address() as any).port, close: () => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}
