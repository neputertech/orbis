<p align="center"><img src="assets/logo.svg" alt="Orbis logo" width="88"></p>

<h1 align="center">Orbis</h1>

<p align="center">An open-source desktop workspace for independent browser profiles.<br>Each profile has its own storage, proxy, extensions and browser fingerprint, and everything stays on your computer.</p>

<p align="center">
  <a href="https://github.com/neputertech/orbis/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/neputertech/orbis/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/neputertech/orbis/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/neputertech/orbis"></a>
</p>

![Orbis profile list](docs/screenshots/orbis-profiles.png)

## Why Orbis

- **Local-first.** Profiles, cookies, proxy credentials and saved account details stay on your machine, encrypted with your operating system's vault. Nothing is uploaded unless you set up sync yourself.
- **Open source.** You can read exactly what the app does with your sessions and credentials.
- **Real Chromium.** Every profile runs in its own Chromium process with a fingerprint engine built from open, auditable Chromium patches.
- **Scriptable.** A local REST API, an API compatible with Dolphin{anty} tooling, a no-code scenario builder and an MCP server for AI agents.

## Features

- **Profiles:** independent storage and persistent sessions, folders, tags, statuses, notes, templates, bookmarks, start pages, bulk editing, mass creation, XLSX/CSV/JSON import with column mapping, cookie and localStorage import/export, and a recoverable Trash.
- **Fingerprints:** persistent native seeds for OS identity and Client Hints, CPU, memory, GPU presets, canvas, WebGL, audio, client rectangles, fonts, WebRTC, WebGPU, screen, language, time zone and geolocation (derived from the proxy or set manually). See [profile coverage](docs/PROFILE-COVERAGE.md) for what is native and what is emulated.
- **Proxies:** HTTP, HTTPS, SOCKS4, SOCKS5 and SSH. Paste-to-fill, bulk import, a check before saving (exit IP, location, latency, spam-list lookup), provider rotation links and per-profile assignment.
- **Extensions:** install from Chrome Web Store links, ZIP or signed CRX3 files, or unpacked Manifest V3 folders, with signature verification and per-profile assignment.
- **Cloud sync (optional):** AES-256-GCM encrypted snapshots through a synced folder (OneDrive, Dropbox, Syncthing) or your own [sync server](docs/CLOUD-SYNC.md), with leases to prevent opening the same profile twice.
- **Automation:** a scenario builder with 37 blocks, a synchronizer that mirrors one window to many, Cookie Robot for warming up profiles, and an MCP server. See [AUTOMATION.md](docs/AUTOMATION.md).
- **API:** an authenticated loopback REST API with DevTools endpoints for Playwright and Puppeteer, plus an opt-in Dolphin{anty}-compatible API. See [API.md](docs/API.md).
- **Migration:** `scripts/migrate-from-dolphin.ts` copies folders, statuses, proxies and profiles from a local Dolphin{anty} installation.

## Install

Download the latest Windows installer from [Releases](https://github.com/neputertech/orbis/releases/latest), run it, and open **Orbis** from the Start menu. The Chromium engines are bundled, so you don't need Chrome installed.

- **Supported:** Windows 10 and 11, x64.
- **Unsigned:** the installer is not code-signed yet, so Windows SmartScreen may warn you. Choose **More info → Run anyway**, and compare the file with the `SHA256SUMS.txt` published with each release.
- **macOS and Linux:** packaging configs exist but have not been validated. Contributions are welcome.

## Quick start

1. **Browser profiles → New profile:** name it, and optionally add a proxy, start pages and extensions.
2. **Launch** opens the profile in its own Chromium window.
3. **Stop**, or close the window, when you're done. The session is saved.
4. Optional: **Cloud sync → Connect storage** to use the profile on several computers. Use the same passphrase on each.
5. **Developer API** shows the local URL, token and working examples.

Your data lives in `%APPDATA%\Orbis`. **Settings → Open data folder** opens it.

## Build from source

You need Windows 10/11 x64, [Node.js](https://nodejs.org/) 24 LTS or newer, and Git.

```powershell
git clone https://github.com/neputertech/orbis.git
cd orbis
npm ci
npm run browser:install        # standard Chromium (Playwright build)
npm run browser:fingerprint    # Veil native fingerprint engine, checksum-pinned
npm run browser:extended       # optional Clearcote preview engine, checksum-pinned
node scripts/engine-notices.mjs
npm run dev
```

Build the installer with `npm run dist:win`. The output is written to `release/`.

### Tests

```powershell
npm test                  # unit and headless-browser tests
npm run test:desktop      # desktop smoke test (opens the app in an isolated workspace)
npm run test:features
npm run test:workflows
npm run test:automation
```

Tests use isolated workspaces under `.test-data/` and never touch your real profiles. `ORBIS_DATA_DIR` points the app at a different workspace. `ORBIS_TEST=1` turns off login-at-startup and the single-instance lock. The live proxy test needs a proxy you own: set `ORBIS_LIVE_PROXY` (for example `http://user:pass@host:port`) and run `npm run test:proxy:live`.

## Limits

Orbis makes no claim of anonymity or undetectability. Script-level emulation can be detected, and "real" modes intentionally expose your host's values. Reported macOS and Linux identities still run in the Windows engine. Arbitrary GPU strings and physical MAC changes are not implemented. Details are in [profile coverage](docs/PROFILE-COVERAGE.md).

## Responsible use

Orbis is built for legitimate work: managing several accounts you are allowed to operate, agency and social-media work, QA and web testing, ad verification, research and privacy. Use it within the law and the terms of the sites you visit. Don't use it for fraud, account takeover, ban evasion, spam or unauthorized access. The maintainers do not support such use and will not help with it.

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a security issue, see [SECURITY.md](SECURITY.md). Don't open a public issue for it.

## License

Orbis is free software under the [GNU Affero General Public License v3.0](LICENSE). If you distribute a modified version, or run one as a network service, you must publish its source under the same license.

Bundled third-party components keep their own licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Orbis is an independent project by [Neputer Tech](https://neputer.com). It is not affiliated with, endorsed by or derived from the source code of Dolphin{anty}, AdsPower or Raycast. Product names are used only to describe compatibility.
