# Orbis local API

The desktop app must be open. The API listens on **127.0.0.1:38473** by default. Its current port and access token are shown in the API screen. You can disable it or choose another port in Settings. It is deliberately bound to loopback; another computer cannot call it directly.

Every request requires `Authorization: Bearer <your-token>`. Copy the token from the app. Token rotation invalidates the previous token immediately. Requests containing a browser `Origin` header are rejected; use a local script or API client. The request body limit is 42 MB (profile/cookie text remains limited to 2 MB) and the limit is 1,500 authenticated requests per minute.

Successful responses are `{ "success": true, "data": ... }`. Errors are `{ "success": false, "error": { "code": "...", "message": "..." } }`. Typical status codes are 400 for invalid input, 401 for an invalid token, 404 for an unknown record, and 409 for a running profile or a sync conflict. The returned profile and proxy data never contains saved proxy passwords.

| Method | Route | Behavior |
| --- | --- | --- |
| GET | `/v1/health` | Version and readiness |
| GET | `/v1/workspace` | Workspace snapshot, settings, activity, runtime |
| GET | `/v1/profiles` | Active profiles; add `?trash=1` for trash |
| POST | `/v1/profiles` | Create a configuration |
| POST | `/v1/profiles/batch` | Create 1–100 profiles from `{ "count": 5, "profile": { "name": "Research" } }`, with distinct seeds |
| POST | `/v1/profiles/import` | Import `{ "text": "CSV or JSON", "verifyProxies": true }`; validate all rows before committing |
| GET | `/v1/profiles/:id` | Read a profile |
| PATCH | `/v1/profiles/:id` | Update a stopped profile |
| DELETE | `/v1/profiles/:id` | Move a stopped profile to recoverable trash |
| POST | `/v1/profiles/:id/restore` | Restore a profile from trash |
| POST | `/v1/profiles/:id/duplicate` | Copy configuration; optional count 1–100 and randomizeFingerprint (default true). Manual hardware stays fixed; cookies/credentials are excluded |
| POST | `/v1/profiles/:id/start` | Launch; optional JSON `{ "headless": true }` |
| POST | `/v1/profiles/:id/stop` | Save its portable browser state and close it |
| GET | `/v1/profiles/:id/credentials` | Explicit authenticated account-vault retrieval; excluded from ordinary snapshots |
| GET | `/v1/profiles/:id/cookies` | Export `{ "json": "cookie array", "count": 1 }`; sensitive session data |
| POST | `/v1/profiles/:id/cookies` | Import `{ "text": "JSON or Netscape cookies" }` into a stopped profile |
| GET | `/v1/runtime` | Browser lifecycle state and DevTools endpoints |
| GET | `/v1/proxies` | Masked proxy inventory |
| POST | `/v1/proxies` | Add a proxy |
| POST | `/v1/proxies/preview` | Verify draft proxy fields without saving; returns exit IP, location and timezone when available |
| PATCH | `/v1/proxies/:id` | Update a proxy while its profiles are stopped |
| DELETE | `/v1/proxies/:id` | Remove an unassigned proxy |
| POST | `/v1/proxies/:id/check` | Check connection through that proxy |
| GET | `/v1/extensions` | Installed extension library |
| GET | `/v1/sync` | Remote encrypted profile inventory |
| POST | `/v1/sync/:id/push` | Upload a stopped profile |
| POST | `/v1/sync/:id/pull` | Download a stopped profile; optional `{ "preserveLocal": true }` keeps a separate local profile and session before replacing unsynced data |
| POST | `/v1/sync/all` | Synchronize enabled profiles and discover remote profiles |

Create a profile with a local script:

```javascript
const base = 'http://127.0.0.1:38473';
const token = process.env.ORBIS_API_TOKEN;
async function api(route, method = 'GET', body) {
  const response = await fetch(base + route, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error.message);
  return result.data;
}
const profile = await api('/v1/profiles', 'POST', {
  name: 'Research',
  group: 'Work',
  tags: ['research'],
  locale: 'en-US',
  timezone: 'Asia/Kathmandu',
  startupUrls: ['https://example.com'],
});
const runtime = await api(`/v1/profiles/${profile.id}/start`, 'POST', {});
console.log(runtime.endpoint);
// Stop from Orbis or this API to capture the final browser session.
await api(`/v1/profiles/${profile.id}/stop`, 'POST', {});
```

Attach Playwright to a running profile using `chromium.connectOverCDP(runtime.endpoint, { noDefaults: true })` (Playwright 1.60 or newer). This preserves the existing context's download and display settings. A client connecting with default overrides takes control of download handling and should save its own downloads with `download.saveAs(...)`. Keep the browser open until your script is done, then stop it through Orbis. Its DevTools port is also local-only. Treat the local API token and DevTools address as access to your browser sessions.

Profile fields include `name`, `group`, `status`, `tags`, `platform` (`general`, `facebook`, `google`, `tiktok`, `amazon`, `crypto`, `onlyfans`), `color`, `notes`, `notesFormat` (`plain`/`markdown`), `noteColor`, `noteStyle` (`plain`/`tint`/`solid`), `proxyId`, `extensionIds`, `startupUrls`, `locale`, `timezone`, `userAgent`, `syncEnabled`, `accountLogin`, `accountPassword`, `cookiesText`, and `fingerprint`. Omitting an account field preserves it; an explicit empty string clears it. Account values are encrypted separately; ordinary profile responses expose only `hasCredentials`. Duplication and configuration exports exclude credentials and cookies.

The complete versioned fingerprint schema and generator are in `shared/fingerprint.ts`. A profile create without a fingerprint receives native defaults; supplied `locale`/`timezone` select manual modes. Update an existing object with `{ ...profile.fingerprint, cpu: 12 }`, preserving other required fields. A custom native user agent must match the selected OS and engine major version; blank uses the coherent native identity. `enabled: false` uses Standard mode. Reserved data-path, proxy, security and identity switches are rejected. Unsupported native GPU/memory combinations are rejected rather than ignored. Seeds are normalized to the selected GPU/memory constraints; use the returned configuration as canonical. Native runtime responses include the engine and resolved environment. See the coverage report for native versus emulated behavior.

Proxy fields are `name`, `protocol` (`http`, `https`, `socks4`, `socks5`), `host`, `port`, `username`, and `password`. Omitting a password while updating preserves it; an explicit empty string clears it.

Optional `verify: true` on a proxy create/update saves it immediately and queues a background connection check. Read the proxy inventory for `queued`, `checking`, `healthy`, or `error`, plus exit IP, request latency, country, region, city, timezone and network organization when available. Checks run two at a time. A failed check keeps the saved proxy so you can correct its settings. The desktop Quick input also accepts `host:port:user:password`, `user:password@host:port`, prefixed HTTP/HTTPS/SOCKS4/SOCKS5 URLs and bracketed IPv6. Bulk import previews entries and skips duplicates.

`POST /v1/proxies/preview` accepts the same connection fields, or an existing `id` plus edits. An omitted password with an `id` uses its saved password without revealing it. Previewing never creates a proxy, edits a saved proxy or changes activity history. The desktop automatically previews a complete draft after a short pause, and clears the old result whenever connection fields change. IPinfo is queried through the proxy for its IP location; if it is unavailable, an IPify check through the same proxy can still verify the exit IP. Missing location data is shown as unavailable. A recognized input format alone does not mean the proxy is reachable.

Cloud credentials, the cloud passphrase, native file dialogs, and local token rotation are configured in the desktop app rather than exposed as REST operations. The API does not import Dolphin account credentials or connect to Dolphin services.

## Added in 0.4.0

| Method | Route | Behavior |
| --- | --- | --- |
| PATCH | `/v1/profiles/bulk` | `{ "ids": [...], "changes": { "group": "Work", "status": "Review", "tags": ["work"], "proxyId": null } }`; validate all stopped profiles before saving |
| GET / POST | `/v1/profiles/:id/storage` | Export localStorage origins, or import `{ "text": "JSON origins object" }`; merges keys on next launch without replacing history/cookies |
| GET / POST | `/v1/templates` | List, or save `{ "profileId": "...", "name": "..." }`; credentials and browser sessions are excluded |
| DELETE | `/v1/templates/:id` | Remove a template |
| POST | `/v1/proxies/:id/rotate` | Request the encrypted provider URL and recheck the exit IP; assigned profiles must be stopped |
| POST | `/v1/extensions` | Import `{ "storeUrl": "official Web Store URL" }` or `{ "archiveBase64": "ZIP or signed CRX3" }` |
| PATCH | `/v1/extensions/:id` | Set `defaultEnabled`, `platforms` and optional `applyExisting: true` for matching stopped profiles |
| POST | `/v1/extensions/:id/replace` | Replace from `archiveBase64`, `storeUrl`, or `{ "source": "store" }` for an existing Store extension; preserves its ID and assignments |
| DELETE | `/v1/extensions/:id` | Remove an unassigned extension |

Batch creation accepts `randomize: { "gpu": false, "memory": false, "cpu": false, "screen": false }`. Each profile receives a distinct seed; manual settings remain fixed unless explicitly randomized. Copying accepts `count` and `randomizeFingerprint`; use false to retain the exact fingerprint.

Profile imports accept `workbookBase64` for XLSX's first worksheet, or text/JSON, plus `options`: `delimiter`, zero-based `headerRow`, `hasHeader`, `mapping` (field name to zero-based column), `namePattern` and `defaults`. Naming macros are `{{COUNT.ID}}`, `{{AUTH.LOGIN}}`, `{{EMAIL.LOGIN}}`, `{{DATE}}`. Text and workbook input are limited to 2 MB. Formulas are read only as cached data; macros/links never execute. Profile rows may include encrypted `emailLogin`, `emailPassword` and `authToken` in addition to account login/password. Omitted credential fields are retained; an explicit empty string clears a field.

`bookmarks` is an array of `{ "name": "Docs", "url": "https://example.com" }`, up to 100 entries. Orbis maintains its own bookmark folder and preserves other bookmarks. Proxy `rotationUrl` is encrypted and omitted from ordinary responses; `hasRotationUrl` reports presence. SOCKS4 accepts a user ID and has no password authentication.

New profiles created through the UI and API share automatic environment defaults unless manual locale/timezone values or a fingerprint are supplied. Cloud-enabled launches acquire a renewable device lease and reject outdated remote revisions. Normal browser close completes recovery before auto-upload; failed recovery stays pending. Upgrade the bundled self-hosted sync server when upgrading clients to use leases.

### Optional native engine (0.5)

`fingerprint.engine` may be omitted/`legacy` for Chromium 153, or `extended` for the optional Chromium 151 Windows preview. The preview uses `fonts: "masked"`, `audio: "real"` (or `"off"`), `clientRects: "real"`, and `screenMode: "manual"`. Canvas/WebGL Real versus Noise is shared. GPU indices 0–56 preserve the NVIDIA catalogue; 57–61 are AMD and 62–66 Intel. Memory 2/4/8 is independent and does not change the seed. GPU reporting is native metadata; rendering uses actual hardware. Unsupported combinations are rejected before batch mutations. A supplied UA must match the selected engine major.

## Added in 0.6.0

| Method | Route | Behavior |
| --- | --- | --- |
| POST | `/v1/profiles/quick` | `{ "os": "windows" \| "macos" \| "linux", "windows11": false }`; random native fingerprint, remembers the OS |
| GET | `/v1/profiles/:id/history` | Timeline (`entries`), `totalSessionSeconds`, `launches` |
| POST | `/v1/profiles/:id/pin` | `{ "pinned": true }` |
| POST | `/v1/profiles/:id/unlock` | `{ "password": "..." }` unlocks a password-protected profile for this app session |
| POST | `/v1/profiles/:id/folder` | `{ "folderId": "..." }`, or `{}` to remove from its folder |
| DELETE | `/v1/profiles/:id?permanent=1` | Deletes permanently (browser data, credentials, history) instead of moving to Trash |
| GET / POST / PATCH / DELETE | `/v1/folders[/:id]` | `{ "name", "icon", "pinned" }`; `DELETE ?withProfiles=1` also moves its profiles to Trash |
| GET / POST / PATCH / DELETE | `/v1/statuses[/:id]` | `{ "name", "color": "red" \| "orange" \| "purple" \| "green" \| "blue" }`; renames apply to profiles |
| GET / POST / PATCH / DELETE | `/v1/homepages[/:id]`, `/v1/bookmarks[/:id]` | `{ "name", "url", "scopes": ["all"] }` or `{ "text": "Name::link\n…", "scopes": ["google"] }` |

Password-protected profiles reject launch, edit, cookie/storage export or import, and deletion with HTTP 403 (`PROFILE_LOCKED`) until unlocked, or when the request carries `"profilePassword"`. Three wrong attempts block the profile for one hour. `POST /v1/profiles/:id/start` also accepts `noTabs` and `profilePassword`.

## Dolphin{anty}-compatible API (0.6)

Turn it on in **Developer API → Dolphin{anty}-compatible API**. It listens on `http://localhost:3001` by default; choose another port while Dolphin itself is running. Authenticate as in Dolphin: `POST /v1.0/auth/login-with-token` with `{ "token": "<Orbis API token>" }` authorizes this computer until Orbis restarts. You can also send `Authorization: Bearer <token>` on any route. Requests from web pages (with `Origin` or a cross-site `Sec-Fetch-Site` header) are rejected.

IDs are stable integers assigned on first use (Orbis UUIDs are also accepted in paths). Responses use Dolphin's shapes: Laravel-style pagination (`current_page`, `data`, `last_page`, `total`), `{ "data": {...} }` for single records, and `browser_profile_full` fields (`useragent{mode,value}`, `webrtc{mode,ipAddress}`, `webglInfo{mode,vendor,renderer}`, `timezone`, `locale`, `geolocation`, `cpu`, `memory`, `screen{mode,resolution}`, `ports{mode,blacklist}`, `macAddress`, `deviceName`, `statusId`, `folder`, `tabs`, `notes`, `pinned`, `running`).

| Dolphin route | Orbis behavior |
| --- | --- |
| `GET\|POST /v1.0/browser_profiles/:id/start?automation=1&headless=1` | Starts; returns `{ success, automation: { port, wsEndpoint } }`. Body may include `screenWidth`, `screenHeight`, `dpr`, `noTabs`, `browserProfilePassword` |
| `GET /v1.0/browser_profiles/:id/stop` | Managed stop (session saved, then synced if enabled) |
| `POST /v1.0/browser_profiles/start` | Temporary profile with optional `proxy`; deleted with its proxy when closed |
| `POST /v1.0/cookies/import`, `POST /v1.0/export-cookies`, `POST /cookies/import`, `POST /cookies/export` | Dolphin cookie format (`expirationDate`, `sameSite: no_restriction\|lax\|strict`) |
| `GET\|POST /v1.0/local-storage/export[/:id]`, `POST /v1.0/local-storage/import` | `[{ domain, data: { key: value } }]` |
| `GET /browser_profiles`, `GET /browser_profiles/list-cursor` | Filters `query`, `noteQuery`, `tags[]`, `statuses[]`, `mainWebsites[]`, `proxies[]`, `folders[]`, `ids[]`; `sortBy`, `order`, `limit`, `page`, `cursor` |
| `POST /browser_profiles`, `PATCH /browser_profiles/:id`, `GET`, `DELETE` (`forceDelete`) | Dolphin fields are mapped to the native fingerprint; incompatible values return `warnings` (for example a user agent from another Chrome version is replaced with the engine's own) |
| `POST /browser_profiles/mass`, `PATCH /browser_profiles/bulk`, `DELETE /browser_profiles`, `PATCH /browser_profiles/basket/restore` | Batch create/update/trash/restore |
| `POST /browser_profiles/runs/statuses`, `POST /browser_profiles/runs/force-stop` | Running state and stop for profiles on this computer |
| `/browser_profiles/statuses` (+ `/:id`, `PUT /bulk`) | Status records with Dolphin colors |
| `/folders` (+ `/:id`, `/:id/profile-ids`, `PUT /order`, `POST /mass/attach-profiles`, `DELETE /mass/detach-profiles`) | Folder records with emoji and pin |
| `/proxy` (+ `/:id`), Orbis extras `POST /proxy/:id/check`, `POST /proxy/:id/change-ip` | `type`, `host`, `port`, `login`, `password`, `name`, `changeIpUrl` |
| `GET\|POST\|DELETE /extensions`, `POST /extensions/upload-zipped` | Web Store URL or ZIP (multipart field or `fileBase64`); `mainWebsite` assigns by profile type |
| `/homepages`, `/bookmarks` (+ `PATCH /:id`) | Global start pages and bookmarks by profile type |
| `GET /fingerprints/fingerprint`, `/useragent`, `/webglList`, `/font-list` | Native-engine-compatible values |
| `GET /team/users` | A single local admin user |

Not supported (HTTP 501): profile transfer and sharing, team user management, Cookie Robot. Native-engine limits still apply. Memory above 8 GB is reported as 8 GB, and GPU renderers outside the native catalogue keep a catalogue GPU.

Legacy `fonts: "masked"` is normalized to `"real"` to restore Indic, CJK and emoji fallback. Existing seeds and manual hardware choices are preserved. Background state capture and restoration use hidden native targets. The bundled No Search default is repaired once; an existing provider choice is preserved.
