// Dolphin{anty}-compatible local API. Serves Dolphin's local routes (/v1.0/...) and
// its cloud routes (/browser_profiles, /proxy, /folders, ...) from this computer, so
// scripts written for Dolphin can target http://localhost:<port> with an Orbis token.
import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { OrbisService, Profile, Snapshot } from '../shared/types';
import { dolphinFingerprint, dolphinFolder, dolphinLink, dolphinProxy, dolphinStatus, dolphinWebglList, fromDolphinProfile, mainWebsite, scopesFromDolphin, scopesToDolphin, toDolphinProfile, type MapContext } from './dolphin-map';
import { userAgentFor, defaultFingerprint, validateFingerprint } from '../shared/fingerprint';

const MAX_BODY = 42 * 1024 * 1024;
class ApiError extends Error { constructor(readonly status: number, message: string, readonly code = 'ERROR') { super(message); } }
const notSupported = (feature: string) => new ApiError(501, `${feature} is not available in Orbis (single-user, local-first).`, 'NOT_SUPPORTED');

/** Minimal multipart/form-data reader for one uploaded file. */
function multipartFile(body: Buffer, contentType: string): Buffer | null {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType); if (!boundary) return null;
  const marker = Buffer.from('--' + (boundary[1] ?? boundary[2]));
  let start = body.indexOf(marker);
  while (start >= 0) {
    const next = body.indexOf(marker, start + marker.length); if (next < 0) break;
    const part = body.subarray(start + marker.length + 2, next - 2); const split = part.indexOf('\r\n\r\n');
    if (split > 0 && /filename=/i.test(part.subarray(0, split).toString('utf8'))) return part.subarray(split + 4);
    start = next;
  }
  return null;
}
function paginate<T>(items: T[], query: URLSearchParams, path: string) {
  const limit = Math.max(1, Math.min(1000, Number(query.get('limit')) || 50)), total = items.length, lastPage = Math.max(1, Math.ceil(total / limit));
  const page = Math.max(1, Math.min(lastPage, Number(query.get('page')) || 1)), from = total ? (page - 1) * limit + 1 : null, to = total ? Math.min(total, page * limit) : null;
  const url = (p: number) => `${path}?page=${p}&limit=${limit}`;
  return { current_page: page, data: items.slice((page - 1) * limit, page * limit), first_page_url: url(1), from, last_page: lastPage, last_page_url: url(lastPage), next_page_url: page < lastPage ? url(page + 1) : null, path, per_page: limit, prev_page_url: page > 1 ? url(page - 1) : null, to, total };
}
const list = (query: URLSearchParams, key: string): string[] => [...query.getAll(key), ...query.getAll(key + '[]')].flatMap(v => v.split(',')).map(v => v.trim()).filter(Boolean);
function cookieOut(c: any) {
  return { domain: c.domain, name: c.name, value: c.value, path: c.path ?? '/', expirationDate: typeof c.expires === 'number' && c.expires > 0 ? Math.floor(c.expires) : 0, secure: !!c.secure, httpOnly: !!c.httpOnly, sameSite: c.sameSite === 'Strict' ? 'strict' : c.sameSite === 'Lax' ? 'lax' : 'no_restriction' };
}
function storageOut(origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>) {
  return origins.map(o => ({ domain: o.origin, data: Object.fromEntries(o.localStorage.map(v => [v.name, v.value])) }));
}
function storageIn(items: unknown) {
  if (!Array.isArray(items)) throw new ApiError(400, 'localStorage must be a list of {domain, data}');
  return { origins: items.map((item: any) => { const domain = String(item?.domain ?? ''); const origin = new URL(/^https?:\/\//i.test(domain) ? domain : 'https://' + domain.replace(/^\./, '')).origin; const data = item?.data && typeof item.data === 'object' ? item.data : {}; return { origin, localStorage: Object.entries(data).map(([name, value]) => ({ name, value: typeof value === 'string' ? value : JSON.stringify(value) })) }; }) };
}

export async function createDolphinApiServer(service: OrbisService, options: { port: number }): Promise<{ port: number; close(): Promise<void> }> {
  let loggedIn = false, minute = Date.now(), requests = 0;
  const dispatch = (command: string, payload?: any) => service.dispatch(command, payload);
  const tokenMatches = (value: string) => { const expected = Buffer.from(service.getApiToken()), actual = Buffer.from(value); return actual.length === expected.length && timingSafeEqual(actual, expected); };
  async function context(snapshot: Snapshot = service.snapshot()): Promise<MapContext & { resolve(id: unknown): string | null; num(id: string): number }> {
    const uuids = [...snapshot.profiles.map(p => p.id), ...snapshot.proxies.map(p => p.id), ...(snapshot.folders ?? []).map(f => f.id), ...(snapshot.statuses ?? []).map(s => s.id), ...snapshot.extensions.map(e => e.id), ...(snapshot.homepages ?? []).map(h => h.id), ...(snapshot.globalBookmarks ?? []).map(b => b.id)];
    const ids: Record<string, number> = await dispatch('dolphin.ids', { ids: uuids });
    const reverse = new Map(Object.entries(ids).map(([uuid, n]) => [n, uuid]));
    return { ids, statuses: snapshot.statuses ?? [], folders: snapshot.folders ?? [], proxies: snapshot.proxies, runtime: snapshot.runtime, homepages: snapshot.homepages ?? [], profiles: snapshot.profiles,
      resolve: (id: unknown) => { if (id === null || id === undefined || id === '') return null; const n = Number(id); if (Number.isInteger(n) && /^\d+$/.test(String(id))) return reverse.get(n) ?? null; return String(id); },
      num: (id: string) => ids[id] };
  }
  async function profileId(raw: unknown, includeDeleted = false): Promise<string> {
    const ctx = await context(); const id = ctx.resolve(raw); const profile = ctx.profiles.find(p => p.id === id && (includeDeleted || !p.deletedAt));
    if (!profile) throw new ApiError(404, 'Browser profile not found', 'E_BROWSER_PROFILE_NOT_FOUND'); return profile.id;
  }
  async function saveProfile(body: any, previous?: Profile) {
    const ctx = await context(); const mapped = fromDolphinProfile(body, previous, ctx);
    if (mapped.newProxy) { const proxy = await dispatch('proxy.save', { ...mapped.newProxy, name: mapped.newProxy.name || `${body.name ?? previous?.name ?? 'Profile'} proxy`, verify: true }); mapped.input.proxyId = proxy.id; }
    if (!previous && mapped.input.syncEnabled === undefined) mapped.input.syncEnabled = body.cloudSyncDisabled === false;
    const saved: Profile = await dispatch('profile.save', { ...mapped.input, ...(previous ? { id: previous.id } : {}), ...(body.browserProfilePassword ? { profilePassword: body.browserProfilePassword } : {}) });
    return { saved, warnings: mapped.warnings };
  }
  async function startProfile(id: string, opts: any) {
    const screen = opts.screenWidth && opts.screenHeight ? { width: Number(opts.screenWidth), height: Number(opts.screenHeight), ...(opts.dpr ? { dpr: Number(opts.dpr) } : {}) } : undefined;
    const runtime = await dispatch('profile.start', { id, headless: opts.headless, noTabs: opts.noTabs, screen, imageless: opts.imageless, profilePassword: opts.browserProfilePassword });
    return runtime;
  }
  const automation = (runtime: any) => ({ port: runtime.debugPort, wsEndpoint: runtime.endpoint ? new URL(runtime.endpoint).pathname : '' });
  const truthy = (value: unknown) => value === true || value === 1 || value === '1' || value === 'true';

  async function route(method: string, parts: string[], query: URLSearchParams, body: any, raw: Buffer, contentType: string): Promise<{ status?: number; value: any }> {
    const path = '/' + parts.join('/');
    // ---------- Local API (/v1.0) ----------
    if (parts[0] === 'v1.0') {
      const rest = parts.slice(1);
      if (rest[0] === 'auth' && rest[1] === 'login-with-token' && method === 'POST') { if (!tokenMatches(String(body.token ?? ''))) throw new ApiError(401, 'Invalid token. Use the Orbis API token from the Developer API page.', 'E_UNAUTHORIZED'); loggedIn = true; return { value: { success: true } }; }
      if (rest[0] === 'browser_profiles' && rest.length === 2 && rest[1] === 'start' && method === 'POST') {
        const result = await dispatch('profile.temporary', { proxy: body.proxy, headless: body.headless === true, screen: body.screenWidth && body.screenHeight ? { width: Number(body.screenWidth), height: Number(body.screenHeight), ...(body.dpr ? { dpr: Number(body.dpr) } : {}) } : undefined });
        const ctx = await context(); return { value: { success: true, type: 'temporary', profileId: ctx.ids[result.profile.id], automation: automation(result.runtime) } };
      }
      if (rest[0] === 'browser_profiles' && rest.length === 3 && rest[2] === 'start' && ['GET', 'POST'].includes(method)) {
        const opts = { ...Object.fromEntries(query), ...body }; const id = await profileId(rest[1]);
        const runtime = await startProfile(id, { ...opts, headless: truthy(opts.headless), noTabs: truthy(opts.noTabs), imageless: truthy(opts.imageless) });
        return { value: { success: true, automation: automation(runtime) } };
      }
      if (rest[0] === 'browser_profiles' && rest.length === 3 && rest[2] === 'stop' && ['GET', 'POST'].includes(method)) { await dispatch('profile.stop', { id: await profileId(rest[1]) }); return { value: { success: true, message: null } }; }
      if (rest[0] === 'cookies' && rest[1] === 'import' && method === 'POST') { const id = await profileId(body.profileId); await dispatch('profile.cookies.import', { id, text: JSON.stringify(body.cookies ?? []), profilePassword: body.browserProfilePassword }); return { value: { success: true } }; }
      if (rest[0] === 'export-cookies' && method === 'POST') {
        const cookies: any[] = [], notExported: any[] = [];
        for (const item of Array.isArray(body.browserProfiles) ? body.browserProfiles : []) { try { const result = await dispatch('profile.cookies.export', { id: await profileId(item.id), profilePassword: item.browserProfilePassword }); cookies.push(...result.cookies.map(cookieOut)); } catch (error: any) { notExported.push({ id: item.id, error: error.message }); } }
        return { value: { success: true, cookies, fromArchive: [], notExported } };
      }
      if (rest[0] === 'local-storage' && rest[1] === 'export') {
        if (rest[2]) { const result = await dispatch('profile.storage.export', { id: await profileId(rest[2]), profilePassword: body.browserProfilePassword }); return { value: storageOut(result.origins) }; }
        const data: Record<string, any> = {}; for (const raw of list(query, 'browserProfiles')) { const result = await dispatch('profile.storage.export', { id: await profileId(raw) }); data[raw] = storageOut(result.origins); }
        return { value: { success: true, data } };
      }
      if (rest[0] === 'local-storage' && rest[1] === 'import' && method === 'POST') { const id = await profileId(body.profileId); await dispatch('profile.storage.import', { id, text: JSON.stringify(storageIn(body.localStorage)), profilePassword: body.browserProfilePassword }); return { value: { success: true } }; }
      if (rest[0] === 'import' && rest[1] === 'cookies' && rest[3] === 'robot' && method === 'POST') {
        await dispatch('robot.start', { id: await profileId(rest[2]), urls: Array.isArray(body.data) ? body.data : [], headless: truthy(body.headless), imageless: truthy(body.imageless), profilePassword: body.browserProfilePassword });
        return { value: { success: true } };
      }
      if (rest[0] === 'import' && rest[1] === 'cookies' && rest[3] === 'robot-stop' && ['GET', 'POST'].includes(method)) { await dispatch('robot.stop', { id: await profileId(rest[2]) }); return { value: { success: true } }; }
      if (rest[0] === 'health' || rest[0] === 'version') return { value: { success: true, app: 'orbis', version: service.snapshot().app.version } };
      throw new ApiError(404, 'Unknown local API route');
    }
    // ---------- Cloud-style API ----------
    const ctx = await context();
    const snapshot = service.snapshot();
    if (parts[0] === 'browser_profiles') {
      if (parts[1] === 'statuses') {
        if (parts.length === 2 && method === 'GET') { const q = (query.get('query') ?? '').toLowerCase(); return { value: paginate(ctx.statuses.filter(s => s.name.toLowerCase().includes(q)).map(s => dolphinStatus(s, ctx.ids)), query, path) }; }
        if (parts.length === 2 && method === 'POST') { const status = await dispatch('status.save', { name: body.name, color: body.color ?? 'blue' }); const fresh = await context(); return { status: 201, value: { data: dolphinStatus(status, fresh.ids) } }; }
        if (parts.length === 2 && method === 'DELETE') { await dispatch('status.remove', { ids: (body.ids ?? []).map((id: unknown) => ctx.resolve(id)) }); return { value: { success: true } }; }
        if (parts[2] === 'bulk' && method === 'PUT') {
          const statusId = ctx.resolve(body.status?.id); const status = ctx.statuses.find(s => s.id === statusId);
          const name = status?.name ?? (body.status?.name ? String(body.status.name) : ''); const ids = await Promise.all((body.ids ?? []).map((id: unknown) => profileId(id)));
          await dispatch('profile.bulk', { ids, changes: { status: name } }); return { value: { success: true } };
        }
        const statusId = ctx.resolve(parts[2]); const status = ctx.statuses.find(s => s.id === statusId); if (!status) throw new ApiError(404, 'Status not found');
        if (method === 'GET') return { value: { data: dolphinStatus(status, ctx.ids) } };
        if (method === 'PATCH') { const saved = await dispatch('status.save', { id: status.id, name: body.name ?? status.name, color: body.color ?? status.color }); return { value: { data: dolphinStatus(saved, ctx.ids) } }; }
        if (method === 'DELETE') { await dispatch('status.remove', { id: status.id }); return { value: { success: true } }; }
      }
      if (parts.length === 1 && method === 'GET') {
        const deleted = query.get('trash') === '1' || query.get('basket') === '1';
        let profiles = ctx.profiles.filter(p => deleted ? !!p.deletedAt : !p.deletedAt);
        const q = (query.get('query') ?? '').toLowerCase(), note = (query.get('noteQuery') ?? '').toLowerCase();
        const tags = list(query, 'tags'), statusIds = list(query, 'statuses').map(ctx.resolve), sites = list(query, 'mainWebsites'), proxyIds = list(query, 'proxies').map(ctx.resolve), folderIds = list(query, 'folders').map(ctx.resolve), ids = list(query, 'ids').map(ctx.resolve);
        if (q) profiles = profiles.filter(p => p.name.toLowerCase().includes(q));
        if (note) profiles = profiles.filter(p => p.notes.toLowerCase().includes(note));
        if (tags.length) profiles = profiles.filter(p => tags.some(t => p.tags.includes(t)));
        if (statusIds.length) profiles = profiles.filter(p => statusIds.includes(ctx.statuses.find(s => s.name === p.status)?.id ?? null));
        if (sites.length) profiles = profiles.filter(p => sites.includes(mainWebsite(p.platform) ?? 'none'));
        if (proxyIds.length) profiles = profiles.filter(p => proxyIds.includes(p.proxyId));
        if (folderIds.length) profiles = profiles.filter(p => folderIds.includes(ctx.folders.find(f => f.name === p.group)?.id ?? null));
        if (ids.length) profiles = profiles.filter(p => ids.includes(p.id));
        const sortBy = query.get('sortBy') ?? 'created_at', desc = (query.get('order') ?? 'desc').toLowerCase() !== 'asc';
        const key = (p: Profile) => sortBy === 'name' ? p.name.toLowerCase() : sortBy === 'updated_at' ? p.updatedAt : sortBy === 'lastRunningTime' || sortBy === 'lastStartTime' ? p.lastOpenedAt ?? '' : sortBy === 'id' ? String(ctx.ids[p.id]).padStart(12, '0') : p.createdAt;
        profiles.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (desc ? -1 : 1));
        return { value: paginate(profiles.map(p => toDolphinProfile(p, ctx)), query, path) };
      }
      if (parts[1] === 'list-cursor' && method === 'GET') {
        const limit = Math.max(1, Math.min(1000, Number(query.get('limit')) || 50)); const after = Number(query.get('cursor') || 0);
        const profiles = ctx.profiles.filter(p => !p.deletedAt).sort((a, b) => ctx.ids[a.id] - ctx.ids[b.id]).filter(p => ctx.ids[p.id] > after);
        const page = profiles.slice(0, limit); const next = profiles.length > limit ? String(ctx.ids[page.at(-1)!.id]) : null;
        return { value: { data: page.map(p => toDolphinProfile(p, ctx)), per_page: limit, next_cursor: next, next_page_url: next ? `${path}?cursor=${next}&limit=${limit}` : null, prev_page_url: null, first_page_url: `${path}?limit=${limit}`, last_page_url: null, total: ctx.profiles.filter(p => !p.deletedAt).length, runsAvailable: false } };
      }
      if (parts.length === 1 && method === 'POST') {
        const { saved, warnings } = await saveProfile(body);
        if (body.statusId === undefined && body.status?.id) await dispatch('profile.bulk', { ids: [saved.id], changes: { status: ctx.statuses.find(s => s.id === ctx.resolve(body.status.id))?.name ?? '' } });
        const fresh = await context(); return { status: 201, value: { success: true, browserProfileId: fresh.ids[saved.id], data: { id: fresh.ids[saved.id], uuid: saved.id }, warnings, hardwareWarnings: [] } };
      }
      if (parts.length === 1 && method === 'DELETE') {
        const ids = await Promise.all((body.ids ?? []).map((id: unknown) => profileId(id, true)));
        if (body.forceDelete === true) { await dispatch('profile.purge', { ids, force: true, profilePassword: body.browserProfilePassword }); return { value: { success: true, movedToBasketCount: 0 } }; }
        await dispatch('profile.trash', { ids, profilePassword: body.browserProfilePassword }); return { value: { success: true, movedToBasketCount: ids.length } };
      }
      if (parts[1] === 'bulk' && method === 'PATCH') {
        const results: any[] = [];
        for (const item of Array.isArray(body.items) ? body.items : []) {
          try { const id = await profileId(item.id); const previous = service.snapshot().profiles.find(p => p.id === id)!; await saveProfile(item.values ?? {}, previous); results.push({ id: item.id, code: 'updated' }); }
          catch (error: any) { results.push({ id: item.id, code: /not found/i.test(error.message) ? 'not_found' : /password/i.test(error.message) ? 'password' : 'invalid', message: error.message }); }
        }
        return { value: { success: true, data: { results } } };
      }
      if (parts[1] === 'mass' && method === 'POST') {
        const ids: number[] = [], failed: any[] = [], errors: any[] = [], warnings: string[] = [];
        for (const [index, item] of (Array.isArray(body.items) ? body.items : []).slice(0, 100).entries()) {
          try { const { saved, warnings: w } = await saveProfile(item); const fresh = await context(); ids.push(fresh.ids[saved.id]); warnings.push(...w); }
          catch (error: any) { failed.push({ index, name: item?.name }); errors.push({ index, message: error.message }); }
        }
        return { value: { success: !failed.length, ids, failed, errors, warnings: [...new Set(warnings)], hardwareWarnings: [] } };
      }
      if (parts[1] === 'basket' && parts[2] === 'restore' && method === 'PATCH') { const ids = await Promise.all((body.ids ?? []).map((id: unknown) => profileId(id, true))); await dispatch('profile.restore', { ids }); return { value: { success: true, restoredCount: ids.length } }; }
      if (parts[1] === 'runs' && parts[2] === 'statuses' && method === 'POST') {
        const data: Record<string, any> = {}; for (const raw of body.ids ?? []) { const id = ctx.resolve(raw); const runtime = ctx.runtime.find(r => r.id === id); data[String(raw)] = runtime && runtime.status !== 'stopped' ? [{ runId: id, status: runtime.status, device: 'this computer', startedAt: runtime.startedAt ?? null }] : []; }
        return { value: { data, available: true, hidden: {} } };
      }
      if (parts[1] === 'runs' && parts[2] === 'force-stop' && method === 'POST') {
        const results: Record<string, string> = {}; for (const raw of body.ids ?? []) { try { await dispatch('profile.stop', { id: await profileId(raw) }); results[String(raw)] = 'stopped'; } catch (error: any) { results[String(raw)] = error.message; } }
        return { value: { results, skipped: {}, batchId: randomUUID(), delivery: 'ok' } };
      }
      if (parts[1] === 'transfer' || parts[1] === 'access' || parts[2] === 'access') throw notSupported('Profile transfer and sharing');
      if (parts.length === 2) {
        const id = await profileId(parts[1], method === 'GET');
        const profile = service.snapshot().profiles.find(p => p.id === id)!;
        if (method === 'GET') { const data: any = toDolphinProfile(profile, ctx); if (!profile.locked) { try { const cred = await dispatch('profile.credentials', { id }); data.login = cred.login || null; data.password = cred.password || null; } catch { /* locked */ } } return { value: { data } }; }
        if (method === 'PATCH') { const { saved, warnings } = await saveProfile(body, profile); const fresh = await context(); return { value: { data: toDolphinProfile(service.snapshot().profiles.find(p => p.id === saved.id)!, fresh), warnings } }; }
        if (method === 'DELETE') {
          if (body.forceDelete === true || query.get('forceDelete') === 'true') { await dispatch('profile.purge', { ids: [id], force: true, profilePassword: body.browserProfilePassword }); return { value: { success: true, movedToBasketCount: 0 } }; }
          await dispatch('profile.trash', { ids: [id], profilePassword: body.browserProfilePassword }); return { value: { success: true, movedToBasketCount: 1 } };
        }
      }
    }
    if (parts[0] === 'folders') {
      if (parts.length === 1 && method === 'GET') { const q = (query.get('query') ?? '').toLowerCase(); return { value: paginate((snapshot.folders ?? []).filter(f => f.name.toLowerCase().includes(q)).map(f => dolphinFolder(f, ctx)), query, path) }; }
      if (parts.length === 1 && method === 'POST') { const folder = await dispatch('folder.save', { name: body.name, icon: body.emoji ?? '📁', pinned: body.isPinned === true }); const fresh = await context(); return { status: 201, value: { data: { id: fresh.ids[folder.id] } } }; }
      if (parts[1] === 'order' && method === 'PUT') {
        const order = (Array.isArray(body.folders) ? body.folders : []).map((f: any) => ({ id: ctx.resolve(f.id), order: Number(f.order) }));
        const current = [...(snapshot.folders ?? [])].sort((a, b) => a.order - b.order).map(f => f.id); const ranked = new Map<string, number>(order.map((o: any) => [o.id, o.order]));
        current.sort((a, b) => (ranked.get(a) ?? 1e9) - (ranked.get(b) ?? 1e9)); await dispatch('folder.order', { ids: current }); return { value: { success: true } };
      }
      if (parts[1] === 'mass' && parts[2] === 'attach-profiles' && method === 'POST') { const ids = await Promise.all((body.profileIds ?? []).map((id: unknown) => profileId(id))); await dispatch('folder.attach', { id: ctx.resolve(body.folderId), profileIds: ids, profilePassword: body.password }); return { value: { success: true } }; }
      if (parts[1] === 'mass' && parts[2] === 'detach-profiles' && method === 'DELETE') { const ids = await Promise.all((body.profileIds ?? []).map((id: unknown) => profileId(id))); await dispatch('folder.detach', { profileIds: ids }); return { value: { success: true } }; }
      const folderId = ctx.resolve(parts[1]); const folder = (snapshot.folders ?? []).find(f => f.id === folderId); if (!folder) throw new ApiError(404, 'Folder not found');
      if (parts[2] === 'profile-ids' && method === 'GET') { const members = ctx.profiles.filter(p => p.group === folder.name && !p.deletedAt); return { value: { data: { profileIds: members.map(p => ctx.ids[p.id]), hasProfileWithPassword: members.some(p => p.hasPassword) } } }; }
      if (parts.length === 2 && method === 'GET') return { value: { data: dolphinFolder(folder, ctx) } };
      if (parts.length === 2 && method === 'PATCH') { await dispatch('folder.save', { id: folder.id, ...(body.name !== undefined ? { name: body.name } : {}), ...(body.emoji !== undefined ? { icon: body.emoji } : {}), ...(body.isPinned !== undefined ? { pinned: body.isPinned === true } : {}) }); return { value: { success: true } }; }
      if (parts.length === 2 && method === 'DELETE') { const result = await dispatch('folder.remove', { id: folder.id, withProfiles: query.get('withProfiles') === 'true' || query.get('withProfiles') === '1' || body.withProfiles === true }); return { value: { success: true, movedToBasketCount: result.movedToTrash } }; }
    }
    if (parts[0] === 'proxy') {
      if (parts.length === 1 && method === 'GET') { const q = (query.get('query') ?? '').toLowerCase(); const ids = list(query, 'ids').map(ctx.resolve); return { value: paginate(snapshot.proxies.filter(p => `${p.name} ${p.host}`.toLowerCase().includes(q) && (!ids.length || ids.includes(p.id))).map(p => dolphinProxy(p, ctx)), query, path) }; }
      const input = (b: any) => ({ ...(b.type !== undefined ? { protocol: String(b.type).toLowerCase() } : {}), ...(b.host !== undefined ? { host: b.host } : {}), ...(b.port !== undefined ? { port: Number(b.port) } : {}), ...(b.login !== undefined ? { username: b.login ?? '' } : {}), ...(b.password !== undefined ? { password: b.password ?? '' } : {}), ...(b.name !== undefined ? { name: b.name } : {}), ...(b.changeIpUrl !== undefined ? { rotationUrl: b.changeIpUrl ?? '' } : {}) });
      if (parts.length === 1 && method === 'POST') { const proxy = await dispatch('proxy.save', { ...input(body), verify: body.verify !== false }); const fresh = await context(); return { status: 201, value: { data: dolphinProxy(proxy, fresh) } }; }
      const id = ctx.resolve(parts[1]); if (!snapshot.proxies.some(p => p.id === id)) throw new ApiError(404, 'Proxy not found');
      if (parts.length === 2 && method === 'PATCH') { const proxy = await dispatch('proxy.save', { id, ...input(body) }); return { value: { data: dolphinProxy(proxy, ctx) } }; }
      if (parts.length === 2 && method === 'DELETE') { await dispatch('proxy.remove', { id }); return { value: { success: true } }; }
      if (parts[2] === 'check' && method === 'POST') { const result = await dispatch('proxy.check', { id }); return { value: { success: result.status === 'healthy', data: result } }; }
      if ((parts[2] === 'change-ip' || parts[2] === 'rotate') && ['GET', 'POST'].includes(method)) { const result = await dispatch('proxy.rotate', { id }); return { value: { success: result.status === 'healthy', data: result } }; }
    }
    if (parts[0] === 'extensions') {
      const out = (e: Snapshot['extensions'][number], ids: Record<string, number>) => ({ id: ids[e.id], ...{ teamId: 1, userId: 1 }, name: e.name, extensionId: e.storeId ?? null, url: e.storeId ? `https://chromewebstore.google.com/detail/${e.storeId}` : '', favicon: null, sharedToEntireTeam: false, mainWebsite: e.defaultEnabled ? ['all'] : scopesToDolphin(e.platforms ?? []), type: e.storeId ? 'link' : 'file', version: e.version, createdAt: e.createdAt, updatedAt: e.updatedAt ?? e.createdAt });
      if (parts.length === 1 && method === 'GET') { const q = (query.get('query') ?? '').toLowerCase(); return { value: paginate(snapshot.extensions.filter(e => e.name.toLowerCase().includes(q)).map(e => out(e, ctx.ids)), query, path) }; }
      const assign = async (id: string) => { const scopes = scopesFromDolphin(body.mainWebsite); await dispatch('extension.update', scopes.includes('all') ? { id, defaultEnabled: true } : { id, platforms: scopes }); };
      if (parts.length === 1 && method === 'POST') { const extension = await dispatch('extension.import', { storeUrl: body.url }); await assign(extension.id); const fresh = await context(); return { status: 201, value: { data: out(service.snapshot().extensions.find(e => e.id === extension.id)!, fresh.ids) } }; }
      if (parts[1] === 'upload-zipped' && method === 'POST') {
        const file = contentType.startsWith('multipart/') ? multipartFile(raw, contentType) : body.fileBase64 ? Buffer.from(String(body.fileBase64), 'base64') : null;
        if (!file) throw new ApiError(400, 'Upload a ZIP file (multipart field "file") or JSON {"fileBase64": "..."}');
        const extension = await dispatch('extension.import', { archiveBase64: file.toString('base64') }); if (body.mainWebsite) await assign(extension.id); return { value: { success: true, data: { id: (await context()).ids[extension.id] } } };
      }
      if (parts.length === 1 && method === 'DELETE') { for (const raw of body.ids ?? []) await dispatch('extension.remove', { id: ctx.resolve(raw) }); return { value: { success: true } }; }
    }
    if (parts[0] === 'homepages' || parts[0] === 'bookmarks') {
      const kind = parts[0] === 'homepages' ? 'homepage' : 'bookmark', records = (parts[0] === 'homepages' ? snapshot.homepages : snapshot.globalBookmarks) ?? [];
      if (parts.length === 1 && method === 'GET') { const q = (query.get('query') ?? '').toLowerCase(); const sites = list(query, 'mainWebsites'); return { value: paginate(records.filter(l => `${l.name} ${l.url}`.toLowerCase().includes(q) && (!sites.length || scopesToDolphin(l.scopes).some(s => sites.includes(s)))).map(l => dolphinLink(l, ctx.ids)), query, path) }; }
      if (parts.length === 1 && method === 'POST') {
        const scopes = scopesFromDolphin(body.mainWebsite);
        if (Array.isArray(body.data)) { let successCount = 0, rejectCount = 0; for (const item of body.data) { try { await dispatch(`${kind}.save`, { name: item.name, url: item.url, scopes }); successCount++; } catch { rejectCount++; } } return { status: 201, value: { successCount, rejectCount } }; }
        const link = await dispatch(`${kind}.save`, { name: body.name, url: body.url, scopes }); const fresh = await context(); return { status: 201, value: { success: true, bookmarkId: fresh.ids[link.id], data: { id: fresh.ids[link.id] } } };
      }
      if (parts.length === 1 && method === 'DELETE') { await dispatch(`${kind}.remove`, { ids: (body.ids ?? []).map((id: unknown) => ctx.resolve(id)) }); return { value: { success: true } }; }
      if (parts.length === 2 && method === 'PATCH') { const id = ctx.resolve(parts[1]); const item = Array.isArray(body.data) ? body.data[0] : body; const link = await dispatch(`${kind}.save`, { id, name: item.name, url: item.url, ...(body.mainWebsite !== undefined ? { scopes: scopesFromDolphin(body.mainWebsite) } : {}) }); return { value: { data: dolphinLink(link, ctx.ids) } }; }
    }
    if (parts[0] === 'fingerprints') {
      const platform = query.get('platform') ?? 'windows';
      if (parts[1] === 'useragent') { const os = platform.toLowerCase().startsWith('mac') ? 'macos' : platform.toLowerCase().startsWith('lin') ? 'linux' : 'windows'; return { value: { data: userAgentFor(validateFingerprint({ ...defaultFingerprint(), os, architecture: os === 'macos' ? 'arm' : 'x86', osVersion: os === 'macos' ? '14.0.0' : os === 'linux' ? '6.8.0' : '10.0.0' })) } }; }
      if (parts[1] === 'fingerprint') { const [w, h] = String(query.get('screen') ?? '').split('x').map(Number); return { value: dolphinFingerprint(platform, w || undefined, h || undefined) }; }
      if (parts[1] === 'webglList') return { value: dolphinWebglList(platform) };
      if (parts[1] === 'font-list') return { value: [] };
    }
    if (parts[0] === 'cookies' && parts[1] === 'import' && method === 'POST') { const id = await profileId(body.browserProfileId); await dispatch('profile.cookies.import', { id, text: JSON.stringify(body.cookies ?? []), profilePassword: body.browserProfilePassword }); return { value: { success: true, hash: null } }; }
    if (parts[0] === 'cookies' && parts[1] === 'export' && method === 'POST') { const result = await dispatch('profile.cookies.export', { id: await profileId(body.browserProfileId), profilePassword: body.browserProfilePassword }); return { value: { success: true, cookies: result.cookies.map(cookieOut) } }; }
    if (parts[0] === 'team' && parts[1] === 'users') {
      if (method === 'GET') return { value: paginate([{ id: 1, teamId: 1, username: 'local', displayName: 'This computer', telegram: null, role: 'admin', teamleads: [], access_setting: { canCreateBp: true, unlimitedBp: true, bpLimit: null, bpCount: ctx.profiles.filter(p => !p.deletedAt).length }, created_at: null, updated_at: null }], query, path) };
      throw notSupported('Team management');
    }
    if (parts[0] === 'tags' && method === 'GET') return { value: { data: [...new Set(ctx.profiles.flatMap(p => p.tags))].map((name, i) => ({ id: i + 1, name })) } };
    throw new ApiError(404, 'Unknown API route');
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status: number, value: any) => { res.writeHead(status); res.end(JSON.stringify(value)); };
    try {
      // Web pages (including those open in profiles) must not drive this API.
      const site = String(req.headers['sec-fetch-site'] ?? '');
      if (req.headers.origin || (site && site !== 'none')) return send(403, { success: false, error: 'The local API does not accept requests from web pages' });
      const host = req.headers.host ?? ''; if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return send(403, { success: false, error: 'Use the loopback API address' });
      if (Date.now() - minute >= 60000) { minute = Date.now(); requests = 0; } if (++requests > 1500) return send(429, { success: false, error: 'Limit: 1500 requests per minute' });
      const url = new URL(req.url ?? '/', 'http://127.0.0.1'); const method = req.method ?? 'GET';
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if (parts[0] === 'api' && /^v\d$/.test(parts[1] ?? '')) parts.splice(0, 2);
      let raw = Buffer.alloc(0), body: any = {};
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return send(413, { success: false, error: 'Request exceeds 42 MB' });
        const chunks: Buffer[] = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) return send(413, { success: false, error: 'Request exceeds 42 MB' }); chunks.push(Buffer.from(chunk)); }
        raw = Buffer.concat(chunks);
        const type = String(req.headers['content-type'] ?? '').toLowerCase();
        if (raw.length && !type.startsWith('multipart/')) {
          const text = raw.toString('utf8');
          body = type.startsWith('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text);
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'JSON body must be an object');
        }
      }
      // Dolphin's local API trusts this computer after /v1.0/auth/login-with-token.
      // Bearer tokens are accepted on every route, as with Dolphin's cloud API.
      const isLogin = parts[0] === 'v1.0' && parts[1] === 'auth' && parts[2] === 'login-with-token';
      const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1]?.trim();
      if (!isLogin && !(bearer && tokenMatches(bearer)) && !loggedIn) return send(401, { success: false, error: 'Unauthorized. Send "Authorization: Bearer <Orbis API token>" or call POST /v1.0/auth/login-with-token first.' });
      const result = await route(method, parts, url.searchParams, body, raw, String(req.headers['content-type'] ?? '').toLowerCase());
      send(result.status ?? 200, result.value);
    } catch (error: any) {
      const message = error?.message ?? 'Request failed';
      const status = error instanceof ApiError ? error.status : error?.code === 'PROFILE_LOCKED' ? 403 : error instanceof SyntaxError ? 400 : error?.code === 'CONFLICT' || /Stop this profile|already using|unsynced changes|before editing|open on another device/.test(message) ? 409 : /not found/i.test(message) ? 404 : 400;
      send(status, { success: false, error: message, errorObject: { code: error instanceof ApiError ? error.code : error?.code ?? 'E_INVALID_REQUEST', message } });
    }
  });
  server.requestTimeout = 120000; server.headersTimeout = 10000;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); }); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Could not determine the Dolphin-compatible API port');
  return { port: address.port, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
