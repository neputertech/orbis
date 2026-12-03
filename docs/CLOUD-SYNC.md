# Orbis encrypted cloud sync

Orbis supports an encrypted sync folder and a self-hosted HTTPS sync server. There is no hosted Orbis account or paid storage service configured by default. The Cloud sync screen shows this disconnected state until you choose a destination.

## What travels with a profile

A snapshot contains the profile configuration, its assigned proxy credentials, the source of its assigned unpacked extensions, and portable browser state exported by the bundled Chromium engine. Portable state includes cookies, local storage, and supported IndexedDB data. The archive excludes browser cache, browsing history, arbitrary downloaded files, the browser's password manager, and operating-system-bound encryption keys. Websites can expire or revoke sessions independently; a synced cookie does not guarantee a continued login.

The snapshot content is encrypted on the client with AES-256-GCM and a key derived from your passphrase using scrypt. Each upload has a new random 32-byte salt and 12-byte nonce. Modified ciphertext and incorrect passphrases are rejected. The destination sees the profile name, ID, timestamp, encrypted size, and revision hash, but cannot read the encrypted profile content without the passphrase. Local API tokens, sync credentials, and proxy passwords are protected through the desktop operating system's secret storage. Portable browser state is also encrypted at rest by the desktop engine.

Use the **same passphrase** on each device. It must contain at least 12 characters. There is no passphrase recovery service. Changing it does not re-encrypt old snapshots automatically; keep the old passphrase until every snapshot has been deliberately replaced or migrated.

## Sync folder

1. Select **Sync folder**, choose an absolute directory, and enter the passphrase.
2. Put this directory inside a cloud-drive or Syncthing folder if you want that service to transport the encrypted files between devices. Orbis itself does not configure the drive service.
3. Enable cloud sync in each profile's settings.
4. Stop the browser from Orbis, then upload it. Enable automatic sync to upload when a managed browser closes.
5. On another device, select the corresponding transported directory and the same passphrase. Refresh the remote inventory and download the profile.

Orbis uses revision checks and a local lock file when writing snapshots. A drive service can still synchronize two independently changed files in its own order; wait for the drive to finish before moving to another device. Do not open the same profile on two devices at once. If a process is killed during a write, a stale `.lock` file may remain; verify no Orbis sync is active before manually removing that lock. Snapshot files end with `.orbis.json`.

## Self-hosted server

The included Node server stores encrypted snapshots as opaque files. It has one workspace and one shared bearer token; it is intended for your own trusted devices, not as a public multi-tenant service.

On the server, generate a random token with at least 32 characters and provide it through the environment. For example, in PowerShell:

```powershell
$env:ORBIS_SYNC_TOKEN = 'replace-with-your-own-long-random-server-token'
$env:ORBIS_SYNC_DATA = 'E:\OrbisSyncData'
$env:ORBIS_SYNC_PORT = '38474'
npm run sync:server
```

The default bind address is `127.0.0.1`. Put the service behind an HTTPS reverse proxy to use it remotely, and preserve `Authorization`, `If-Match`, and `If-None-Match` request headers. Restrict access at your server or firewall as appropriate. `ORBIS_SYNC_HOST` changes the bind address when required by your deployment. Configure request body limits of at least 64 MB at the reverse proxy.

In Orbis, select **Sync server**, enter its HTTPS base URL, that server token, and your encryption passphrase. HTTP is accepted only for local development on `localhost`, `127.0.0.1`, or `::1`. The server URL must not contain credentials, a query, or a fragment. The source is `server/sync-server.mjs` and can also be run directly with Node.

The server provides authenticated `GET /v1/health`, `GET /v1/profiles`, and `GET`/`PUT /v1/profiles/:id`. New uploads require `If-None-Match: *`; replacing an existing snapshot requires its exact quoted revision in `If-Match`. A changed remote revision returns HTTP 412. The server does not implement remote deletion, user management, billing, or automatic retention. Back up its data directory yourself.

## Conflicts and safe closing

An upload fails if another device changed the remote copy since your last download or upload. A normal download fails if the local profile has unsynced changes. Choose **Keep local copy & download** to preserve the local configuration and its portable browser session as a separate profile, then download the remote version into the original profile. The preserved copy has cloud sync disabled and a new identity. If a final local session snapshot is unavailable, reopen the browser and stop it from Orbis before resolving the conflict. This release does not merge conflicting cookie databases or offer a force-overwrite button.

Use **Stop** or close the browser window normally. Stop captures before closing. Normal window closure recovers committed cookies/localStorage/IndexedDB with the same engine, with website requests blocked, before automatic upload. Failed recovery leaves the profile pending and requires reopening and managed Stop. A failed upload appears in Activity and is not reported as a successful sync.

Snapshots are limited to about 45 MB before envelope expansion, 64 MB in transit. Each extension is limited to 30 MB and 15,000 entries. Only unpacked Manifest V3 Chromium extensions are imported. Manifest V2 is rejected because it cannot run in the bundled Chromium. Extension API support, authentication tied to hardware, IndexedDB compatibility across browser versions, and website session policies may limit portability. Windows is the tested target for this build; builds for other operating systems need their own packaged browser and validation.

## Device leases in 0.4.0

A cloud-enabled launch acquires a 90-second lease, renewed every 30 seconds. Another client at the same server/shared-folder endpoint cannot acquire that profile or replace its snapshot while the lease is active. Orbis closes the browser if renewal fails, keeps its local state, and releases the lease after closing and any upload. Expired leases permit recovery after a crashed client. A newer remote revision must be downloaded before launch.

All participating clients must use Orbis 0.4 or newer. Older clients do not acquire leases and cannot provide coordinated launch exclusion. The included sync server coordinates leases across computers and persists them on disk. Deploy the updated `server/sync-server.mjs` before opening cloud profiles with 0.4 clients; a server without lease support is rejected for those launches. TLS and existing server-token/passphrase requirements remain.

Lease files in a cloud-drive replicated folder can arrive late or in different orders on separate computers. Atomic shared-folder access is protected, but a drive provider's asynchronous replicas cannot provide authoritative distributed exclusion. Use the Orbis sync server for coordinated leases between computers, and still wait for successful sync before switching devices.

Extension replacements transfer with encrypted snapshots and update the receiving library while affected profiles are stopped. The local account vault also carries optional email credentials and authentication tokens. Browser-internal password-manager entries, history, downloads and extension-private databases remain outside portable snapshots. Native engine switches retain those original files in restore backups.
