# Automation in Orbis 0.7

Orbis 0.7 adds automation features: the Scenario builder, Synchronizer, MCP server, Cookie Robot, proxy spam-list check, bulk fingerprint change and SSH proxies. The Scenario builder, Synchronizer and Cookie Robot are on the **Automation** page in the sidebar.

## Scenario builder

A scenario is a list of steps that run from top to bottom in a profile's own browser, with its proxy and fingerprint.

- **Create:** Automation → Scenarios → **New scenario**. Click a block on the left to add it after the selected step. To put steps inside a **Repeat** or **If** block, click **Add here** in that block, then pick blocks.
- **Edit a step:** select it to see its settings on the right. Each step also has:
  - **If this step fails:** stop the scenario (default), continue with the next step, or jump to another step in the same list.
  - **Retries before failing:** 0–10 attempts, one second apart.
  - **Skip this step:** turns the step off without deleting it.
- **Variables:** write `{{name}}` in any field. Default values are set in the Variables panel (shown when no step is selected) and can be changed for each run. Built-in variables:
  - `{{profile_id}}`, `{{profile_name}}`
  - `{{loop_index}}` (1, 2, 3… inside Repeat) and `{{item}}` (the current line in “For each line”)
  - `{{date}}`, `{{time}}`, `{{timestamp}}`
- **Run:** **Run** next to a scenario, **Run scenario** in a profile's menu, or select profiles and use **Run scenario** in the selection bar. Options:
  - Choose the profiles and how many run at the same time (1–20).
  - Run in the background (headless) and skip images. These apply to profiles that were closed.
  - Profiles opened for the run are closed and saved afterwards unless **Keep profiles open afterwards** is on.
- **Follow runs:** Automation → **Runs** shows progress and the step-by-step log, and lets you stop a run. A run also stops when you stop its profile.
- **Share:** **Export** saves a `.orbis-scenario.json` file, and **Import** loads one. Use **Duplicate** to copy a scenario.

### Blocks

| Group | Blocks |
|---|---|
| Navigation | Open URL, New tab, Switch tab (by number, address or last opened), Close tab, Reload, Back |
| Mouse | Click (CSS, XPath, visible text or coordinates; left, right or middle; single or double), Hover, Scroll (by amount, to an element, to the top or bottom), Choose in list, Upload file |
| Keyboard | Type text (key by key with random pauses), Press key (Enter, Tab, Control+A …) |
| Waiting | Pause (random between min and max), Wait for element (visible, on page, hidden), Wait for address |
| Data | Set variable (replace, append, add a number), Get text, Get attribute, Get address, Random value (number, first or last name, email, password, letters, a line from a list), Spintax `{a|b}`, Run JavaScript (in the page), Screenshot |
| Files & web | Read file (all, a line, a random line, or the next line, which also removes it), Write file (append or replace), HTTP request (through the profile's proxy; can save one JSON field) |
| Logic | If / Otherwise (element exists or visible, address or page text contains, variable equals, contains, not empty or greater than; can be reversed), Repeat (a number of times, for each line, while an element exists), Exit loop, Stop scenario (success or failure), Write to log |
| Profile | Set status, Set notes (replace or add a line), Add tags |

Mouse movement follows a curved path with varying speed, and clicks land at a random point inside the element. Typing uses a random pause between keys.

### Files

Read file, Write file, Upload file and Screenshot only use the **scenario files folder** (`<Orbis data>/scenario-files`). Open it with **Files folder** on the Scenarios tab. Absolute paths and `..` are rejected, so an imported scenario cannot read or change other files on the computer. “Read file → next line” locks the file, so parallel runs never take the same line.

### Not included yet

Dolphin also has blocks that call paid third-party services, such as captcha solving and SMS numbers. They were left out on purpose and can be added later as optional blocks. The editor is a step list, not Dolphin's free-form canvas. The saved data could support a canvas view later.

## Synchronizer

1. Automation → **Synchronizer**.
2. Choose the **master** and one or more **followers**, then **Start synchronizer**. Closed profiles are opened, and **Arrange windows side by side** tiles all the windows at the same size.
3. Work in the master window. These are repeated in each follower:
   - mouse clicks, movement and wheel scrolling
   - typing, shortcuts and pasted text
   - page scroll position
   - switching tabs
   - new tabs
   - typed addresses, including Back and Forward
4. **Stop synchronizer** ends the session. It also ends when the master closes. A follower that closes simply drops out.

How it works: the input is recorded in a separate script world inside the master page. The page's own scripts cannot see that world (this is covered by a test). The input is then replayed in the followers as real browser input at the same coordinates. Keep window sizes, zoom and open tabs the same in all windows.

Limit: clicks inside embedded frames (iframes, used for example by some captchas and payment forms) are not repeated. Do those in each window.

## Cookie Robot

Use **Cookie Robot** in a profile's menu, in the selection bar for several profiles, or on Automation → Cookie Robot.

- Enter one site per line, or use **Add popular sites**.
- Set how long to stay on each site (minimum and maximum seconds).
- Optionally skip images (fonts and video are skipped too) and run headless.
- Each site opens in a new tab of the profile's own browser. The robot waits for the page to load, scrolls like a reader, and moves on. A site that fails is logged and skipped.
- Profiles that were closed are stopped afterwards, which saves their cookies.

Dolphin-compatible API:

- Start: `POST /v1.0/import/cookies/{id}/robot` with `{ "data": [urls], "headless": false, "imageless": true }`
- Stop: `GET /v1.0/import/cookies/{id}/robot-stop`

## MCP server for AI agents

Developer API → **MCP server for AI agents**. It is off by default.

When on, it serves Streamable HTTP at `http://127.0.0.1:28771/mcp`:

- It accepts connections from this computer only.
- It requires the Orbis API token as `Authorization: Bearer <token>`.
- It rejects requests from browser pages.

Add it to Claude Code:

```powershell
claude mcp add --transport http orbis http://127.0.0.1:28771/mcp --header "Authorization: Bearer YOUR_ORBIS_API_TOKEN"
```

Access levels decide which tools an agent can see:

| Level | Tools |
|---|---|
| Read only | list_profiles, get_profile, profile_history, list_proxies, list_folders, list_statuses, list_tags, list_extensions, list_scenarios, list_runs |
| Read and write | the above, plus create_profiles, update_profile, bulk_update_profiles, start_profile (returns the CDP endpoint), stop_profile, add_proxy, check_proxy, rotate_proxy_ip, create_folder, create_status, run_cookie_robot, run_scenario, stop_run |
| Full control | the above, plus delete_profiles (Trash or permanent), export_cookies, import_cookies, delete_proxy |

## SSH proxies, spam-list check, bulk fingerprints

- **SSH proxies:** choose **SSH** when you add a proxy, or paste `ssh://user:password@host:22` (the port defaults to 22). Instead of a password you can paste an OpenSSH or PEM private key; the password field then unlocks the key. Orbis connects to the SSH server and tunnels the browser through it, like `ssh -D`. SSH host keys are not pinned, the same as in Dolphin.
- **Spam lists:** when a proxy check succeeds, Orbis also looks the exit IP up in Spamhaus ZEN, SpamCop, Barracuda, PSBL, UCEPROTECT, DroneBL, NiX Spam and s5h.net. The proxy list shows “Clean in N spam lists” or “In N spam lists”; hover for the names. Lists that refuse lookups from public DNS servers (Spamhaus refuses many) count as “no answer”.
- **Bulk fingerprint change:** select profiles → **Edit** → *Fingerprint (generate new)*. Each profile gets a new, distinct fingerprint seed and keeps its OS and engine. Optionally also randomize the graphics card, CPU cores, memory and screen. The profiles must be stopped.

## Tests

- `npm test`: unit and real-browser tests, including:
  - Cookie Robot with real cookies
  - the Synchronizer on the native fingerprint engine, with a check that the page cannot see the capture hook
  - the Scenario runner against a real form
  - the MCP tools and their access levels
  - the SSH tunnel through a real SSH server
  - spam-list classification
- `npm run test:automation`: opens the built app, goes through the new screens, and saves screenshots to `docs/screenshots/orbis-*.png`.
