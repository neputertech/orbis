# Orbis profile coverage — 0.5.0

Updated 2026-11-14. Extends the 0.3 profile implementation. Orbis now has a native fingerprint engine and an expanded profile editor. It remains an independent implementation and does not claim complete parity with Dolphin's proprietary engine.

## 0.5 compatibility and native GPU update

Existing native profiles retain Chromium 153, their seeds, GPU selections and memory constraints. Its embedded font mask is disabled because it replaced Indic/emoji fonts with Latin-only clones. The editor shows Real fonts. System fallback and downloaded web fonts remain functional.

Advanced → Native engine adds an **optional Chromium 151 preview**, the BSD-licensed Clearcote open build v0.1.0-pre.25 (source commit `f3a4166`). It provides 57 NVIDIA, five AMD and five Intel native metadata presets, independent 2/4/8 GB memory, platform font masking and native WebRTC address controls. No account, hosted service or runtime license call is used. Existing profiles are not switched or downgraded automatically.

GPU reporting is native in pages, iframes and dedicated/shared/service workers. Rendering still uses the physical GPU; this does not emulate AMD/Intel hardware, drivers or performance. The preview supports Windows identities and manual screen presets. Canvas and WebGL share a native rendering mode; audio uses natural samples/platform metadata and geometry stays real. Unsupported combinations fail validation. Interface blocking and media aliases still use supplemental adapters.

Session checkpoints, imports and recovery use hidden native targets, locally fulfilled documents and the Apache-licensed Playwright storage serializer. They retain cookies/localStorage/IndexedDB without opening visible tabs, stealing focus or adding visits to history. Old history entries created by earlier versions are retained.

Native profiles with the bundled **No Search** default receive DuckDuckGo once through offline browser initialization. A chosen provider is preserved. This prevents address-bar searches becoming invalid HTTP hostnames. Session-only cookies from a completed checkpoint are restored after initialization. Interrupted sessions defer setup until a clean Stop/reopen. The empty-profile start page uses CDP document creation because the preview suppresses Playwright's console-based `setContent` handshake.

Run `npm run test:fingerprint` and `npm run test:extended` to measure coverage on your machine; reports are written to `docs/qa/` (not committed).

## Browser implementation

Native mode bundles Veil Chromium 153.0.8010.52, official v0.10.27 Windows x64 archive, SHA-256 `41eab9357d1b28d1337f7fb796e1103e531421af4187e9458b6051a87e60ca38`. Native patches are MIT licensed. Pinned source commit: `8b8c86ba9b8e00f0bb9a1a54152674d8beb68a63`. The portable archive needed a missing Windows assembly manifest. Separate Orbis launchers have their own PE icon/product descriptions. Native engine code is unchanged.

Native patches handle seed-based canvas, GPU, audio, geometry, fonts, CPU, memory, screen, language, timezone, location, User-Agent and Client Hints. Supplemental realm adapters implement independent canvas/WebGL modes, blocked interfaces, media aliases and local WebRTC address rewriting. They run in pages/frames and before scripts in dedicated, shared and service workers, with target deduplication in the controller when a worker is attached more than once. Adapter state is not published to page globals. Independent WebGL noise covers typed readback, pixel-pack buffers, copied buffers and pack offsets. Failed adapter initialization closes the browser. The editor's coverage details distinguish native and supplemental behavior.

Standard mode retains the original Chrome for Testing engine. Existing profiles keep Standard mode until edited. Engine switches require a completed managed Stop. Cookies/localStorage/IndexedDB restore into a fresh directory; the original folder is retained under `restore-backups`. History, browser-saved passwords and extension-private databases are not converted.

## General controls

| Dolphin reference | Orbis 0.5.0 |
| --- | --- |
| Name, status, tags, folder | Persisted; custom statuses have a list filter. Flat folders/groups, without team permissions. |
| Site types | General, Facebook, Google, TikTok, Crypto, OnlyFans, Amazon. |
| Login/password | OS-encrypted account vault; explicit reveal; omitted edits preserve values. Encrypted cloud transport. Separate from browser autofill. |
| Start pages | Up to 20 HTTP/HTTPS pages in separate tabs; empty opens the Orbis start page. |
| Direct/new/saved proxy | Inline quick input, parsing and before-save verification; saved summary. HTTP/HTTPS/SOCKS5. |
| Cookies | Validated JSON/Netscape paste/file import, encrypted pending application, UI/API export. |
| Sync toggle | Fingerprint/configuration, portable state, account vault, proxies and extension sources are encrypted together. Conflict recovery keeps a local vault/session copy. |
| Mass creation | 1–100 profiles, shared chosen configuration, distinct seeds and retained manual GPU/memory. GPU/memory/CPU/screen randomization is explicit. Initial credentials/cookies are shared only when explicitly entered. |
| Smart import | XLSX first worksheet/CSV/TSV/JSON preview, editable column/delimiter mapping, naming macros, separate account/email/token fields, all-row validation, proxy deduplication/checking, new IDs. Proprietary encrypted archives are unsupported. |
| Notes | Plain/Markdown, toolbar, safe rendering, color/style. No imported HTML or scripts execute. |
| Summary/new fingerprint | Live configuration summary and deliberate regeneration. Cancel preserves the saved seed. |

## Fingerprint controls

| Control | Applied behavior and limits |
| --- | --- |
| OS/version, UA and Client Hints | Original engine: native Windows/macOS/Linux reported identities and a Windows 11 version preset. Preview: Windows identities. All run in the Windows executable. Custom UA must match the selected OS and engine major (153 or 151). |
| CPU/architecture/memory | Native core count. Original-engine architecture follows the OS preset: Windows/Linux x86-64, macOS ARM64. Device Memory API supports 2/4/8 GB. Original-engine GPU/memory seed constraints are solved and validated; preview memory is independent. |
| Canvas | Native Real/Noise in the common combined mode; independent modes and blocking also use realm adapters. |
| WebGL | Real/Noise/Off. Independent modes and worker blocking use adapters. GPU information has Real or manual native preset selection. |
| GPU information | Original engine: 57 NVIDIA presets for Windows/Linux and matching Apple presets for macOS. Optional Windows preview: AMD/Intel metadata presets and independent memory. Physical GPU rendering is unchanged. |
| WebGPU | On preserves the engine interface and can expose real adapter details. Off removes the interface through page/worker adapters and passes the native disable flag. |
| Geometry/audio/fonts | Original engine: native Real/Noise geometry/audio, system fonts for multilingual compatibility. Preview: natural audio samples, real geometry and native platform font masking. Audio Off blocks context creation. No Microsoft fonts are bundled. |
| WebRTC | Real; native Disable UDP; Off removes constructors. Original-engine Altered/Manual combine UDP protection with emulated local candidate/SDP rewriting; preview uses native address controls. Altered requires verified proxy IP; Manual supports IPv4. No fake candidate is invented when none exists. Remote descriptions/candidates stay unmodified. Full ICE/TURN calls were not validated. |
| Timezone/language | Auto uses verified proxy metadata/country. Direct uses system timezone and fallback locale. Manual uses explicit values. Includes HTTP language and workers. |
| Geolocation | Auto proxy location, manual coordinates/accuracy, or Real. Ask/Allow/Block permission. Required missing proxy location prevents launch. Direct Auto leaves normal location behavior without IP coordinates. |
| Screen/DPR | Real or native manual resolution/pixel ratio. |
| Media/device alias | Real/Masked/Off. Masking retains actual availability and permissions, aliases IDs/labels, and maps selected IDs back for capture/settings. Does not invent hardware device counts. |
| Video stream | Real, native synthetic camera/microphone, or capture blocked. Synthetic still requires permission. |
| Ports | Real or block selected destination ports through the browser HTTP proxy bridge, including HTTP/HTTPS/WebSockets. Not an OS firewall for every protocol. |
| Do Not Track | Native preference and DNT header. |
| Command line | Validated switches. Managed identity, connection, data-path and security switches are reserved. |
| Hide name/substitute icon | Profile preferences and branded Windows launcher/icon/description. Hidden mode also removes the name from the Orbis start page. |
| MAC address | Not exposed by web APIs; physical adapter changes are not implemented or presented as a working spoof control. |
| Dolphin cookie spoofing | Proprietary behavior has not been reproduced. Actual cookie isolation/import/sync are implemented. |

## QA evidence

The native matrix covers eleven configurations in five realms: main page, cross-origin iframe, dedicated worker, shared worker and service worker (55 observations). Worker probes record initial values at script start. Cases include different seeds, Real surfaces, independent modes, blocked surfaces, 2/4/8 GB, Windows 11/macOS/Linux reported identities, and custom UA. Noise differs between selected seeds; applicable same-configuration samples agree between realms. Disabled Canvas/WebGL/WebGPU behavior is checked in every realm.

Further browser checks exercise a local STUN server in Real/Disable UDP modes; blocked ports never reach the destination; masked device selection still captures synthetic media; geolocation and imported cookies work; engine switches preserve portable state and archive original files. Desktop checks cover vault reveal, safe notes, cancellation, imports, batch creation, status filtering, both themes and 1000×680 layout.

Evidence is produced locally by `npm run test:fingerprint`, `npm run test:extended`, `npm run test:advanced` and `npm run test:features`, which write JSON reports to `docs/qa/` (not committed).

These are scoped observations, not proof about every fingerprint signal or undetectability. Real modes expose host values. Script emulation is detectable/bypassable. The pinned native version is older than the retained standard engine and needs deliberate security updates. macOS/Linux installers and physical Windows 11 hardware were not validated in this Windows 10 session. MCP is deferred.

## Added workflow coverage in 0.4.0

- Configurable 1–100 copies with exact or regenerated fingerprints; copying excludes sessions and credentials.
- Atomic bulk folder/status/tag/proxy/extension/sync changes through the service/API; desktop bulk editor covers folder/status/tags/proxy.
- Reusable configuration templates with fresh seeds and managed profile bookmarks, excluding vault/session data.
- XLSX and configurable Smart Import, including separate encrypted email credentials and authentication tokens.
- Web Store, ZIP and signed CRX3 extension installation; verified publisher identities, package replacement with backups, profile-type assignment and transferred updates.
- SOCKS4 user-ID routing and encrypted provider rotation URLs with stopped-profile checks.
- Normal-window-close session recovery before sync, shared-folder/server device leases, and manual localStorage merge/export without replacing browser history.
- Extension management, bulk metadata, templates and localStorage API routes.

Evidence includes 52 regression tests, 55 realm observations, nine original full workflows, six added desktop workflows, and a real Chrome Web Store install/execution workflow. WebGL buffer/offset/copy checks run in main and worker realms.

Remaining boundaries: no AMD/Intel native GPU catalogue or arbitrary GPU strings; emulated WebRTC/media/independent surfaces are still detectable or bypassable; WebGPU On exposes real adapter information. MAC modification, proprietary cookie spoofing, encrypted Dolphin archives, complete browser-internal session portability, hosted team services, synchronizer/script-builder/Cookie Robot tools, automatic application updates, signing credentials and native macOS/Linux releases are not supplied by this Windows update. MCP remains deferred.
