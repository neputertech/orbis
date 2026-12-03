# Changelog

All notable changes to Orbis are listed here. Versions follow [Semantic Versioning](https://semver.org/).

## [0.7.0] - 2026-12-02

First public release.

### Added
- **Automation page.** See [docs/AUTOMATION.md](docs/AUTOMATION.md).
- **Scenario builder:** 37 blocks with no code needed: open pages, human-like clicks, typing and scrolling, waits, files, HTTP requests, variables, Repeat and If blocks. You can set what happens when a step fails, add retries, run in parallel across profiles (optionally headless), view run logs, and import or export scenarios.
- **Synchronizer:** mirrors clicks, typing, scrolling, new tabs and typed addresses from a master window to tiled follower windows.
- **Cookie Robot:** warms up profiles by visiting a list of sites through each profile's own proxy and fingerprint.
- **MCP server** for AI agents, with read-only, read/write and full access levels. Off by default, listens on 127.0.0.1:28771.
- **SSH proxies:** `ssh://user:password@host:22`, or a private key.
- **Spam-list check:** proxy checks look the exit IP up in 8 public blocklists.
- **Bulk fingerprint change:** gives selected profiles new distinct fingerprints and keeps their OS.
- The profile name is shown at the start of the bookmarks bar.
- Migration from Dolphin{anty}: a `--folder` override, and it reads profiles that are open in Dolphin.

## [0.6.1]

- Edit status, notes and tags inline from the profile list. The Proxy column shows name, country and exit IP, with check buttons.
- Interface zoom and text size (Ctrl + = / − / 0, Ctrl + wheel), and compact or comfortable list spacing.
- `scripts/migrate-from-dolphin.ts` migration script.
- Fixed: copy buttons.

## [0.6.0]

- Folders with icons, pinning and reordering. Custom statuses, pinned profiles, configurable columns, sorting and combined filters. Quick profile.
- Per-profile history, profile passwords, copies with custom names, permanent deletion and Trash auto-cleanup.
- Global start pages and bookmarks by profile type. Browser behavior settings.
- Opt-in Dolphin{anty}-compatible local API (default port 3001).
- Background cross-device sync every 5 minutes.
- Fixed: saving SOCKS4 proxies.

## [0.5.0]

- Optional Clearcote Chromium 151 preview engine with native GPU metadata presets.
- Fixed multilingual text, emoji and web fonts. Background session saves no longer touch visible tabs.

## [0.4.0]

- Fixed fingerprint adapter exposure and WebGL buffer readback.
- Configurable copies, bulk editing, templates, bookmarks, XLSX mapping, Web Store and ZIP extensions, proxy rotation, SOCKS4, recovery after a normal close, and device leases.
