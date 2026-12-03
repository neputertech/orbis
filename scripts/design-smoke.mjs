import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';

// All sample records and encrypted snapshots belong to this isolated test workspace.
const dataDir = path.resolve('.test-data/design-' + randomUUID());
const outputDir = path.resolve('docs/screenshots');
await fs.mkdir(outputDir, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const logs = [];
let desktop;
let page;
try {
  desktop = await electron.launch({ executablePath: process.env.ORBIS_EXECUTABLE || electronPath,
    args: process.env.ORBIS_EXECUTABLE ? [] : ['.'], cwd: path.resolve('.'),
    env: { ...process.env, ORBIS_DATA_DIR: dataDir, ORBIS_TEST: '1' }, timeout: 45000 });
  page = await desktop.firstWindow();
  page.on('pageerror', error => logs.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') logs.push(message.text()); });
  await page.getByRole('heading', { name: /Browser profiles/ }).waitFor();
  await page.waitForFunction(() => !!window.orbis);
  const invoke = (command, payload) => page.evaluate(({ command, payload }) => window.orbis.invoke(command, payload), { command, payload });
  const capture = async name => {
    for (const dismiss of await page.getByRole('button', { name: 'Dismiss notification', exact: true }).all()) await dismiss.click().catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(outputDir, `orbis-raycast-${name}.png`), animations: 'disabled' });
  };
  const fit = async label => {
    const dimensions = await page.evaluate(() => {
      const main = document.querySelector('.main-content');
      const shell = document.querySelector('.app-shell');
      const footer = document.querySelector('.statusbar').getBoundingClientRect();
      return { main: [main.scrollWidth, main.clientWidth], shell: [shell.scrollWidth, shell.clientWidth], footer: footer.bottom, height: innerHeight };
    });
    assert.ok(dimensions.main[0] <= dimensions.main[1] + 1, `${label}: content overflow ${JSON.stringify(dimensions)}`);
    assert.ok(dimensions.shell[0] <= dimensions.shell[1] + 1, `${label}: shell overflow`);
    assert.ok(dimensions.footer <= dimensions.height, `${label}: status bar outside window`);
  };
  const navigate = async (label, heading = label) => {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.locator('h1').filter({ hasText: heading }).waitFor();
    await fit(label);
    assert.equal(await page.locator('.main-content').evaluate(element => element.scrollTop), 0, `${label}: navigation must start at the top`);
  };
  const dialogFit = async () => {
    const bounds = await page.getByRole('dialog').evaluate(element => {
      const dialog = element.getBoundingClientRect(), footer = element.querySelector('.modal-footer')?.getBoundingClientRect();
      return { top: dialog.top, bottom: dialog.bottom, footer: footer?.bottom, height: innerHeight };
    });
    assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.height + 1, `Dialog outside window: ${JSON.stringify(bounds)}`);
    if (bounds.footer) assert.ok(bounds.footer <= bounds.height, 'Dialog actions must remain visible');
  };
  await invoke('settings.save', { apiEnabled: false });
  assert.equal((await invoke('bootstrap')).settings.theme, 'dark');
  await capture('empty');

  const proxies = [];
  for (const [name, protocol, host, port] of [['Research · US', 'http', 'us.proxy.example', 8080], ['Studio · Europe', 'socks5', 'eu.proxy.example', 1080], ['Mobile · APAC', 'https', 'apac.proxy.example', 443]]) {
    proxies.push(await invoke('proxy.save', { name, protocol, host, port, username: 'workspace', password: 'test-only-secret', verify: false }));
  }
  const extensions = [];
  for (const [name, description, permissions] of [['Focus Notes', 'Keep a small research notebook alongside your browsing session.', ['storage']], ['Workspace Bookmarks', 'A local bookmark collection for project resources.', ['bookmarks']], ['Session Helper', 'Quick shortcuts for everyday workspace tasks.', ['storage', 'tabs']]]) {
    const source = path.join(dataDir, 'fixtures', name);
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, 'manifest.json'), JSON.stringify({ manifest_version: 3, name, version: '1.0.0', description, permissions }));
    await desktop.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, source);
    extensions.push(await invoke('extension.import'));
  }
  const profiles = [];
  for (const record of [
    { name: 'Studio · Google', group: 'Studio', tags: ['Work', 'Google'], color: '#ff777c', notes: 'Campaign planning and shared research. Keep this session separate from personal browsing.', proxyId: proxies[0].id, extensionIds: [extensions[0].id, extensions[1].id], syncEnabled: true },
    { name: 'Research · Main', group: 'Research', tags: ['Research'], color: '#a89ce8', proxyId: proxies[1].id, extensionIds: [extensions[0].id], syncEnabled: true },
    { name: 'Marketplace · Europe', group: 'Studio', tags: ['Commerce'], color: '#7bb2de', proxyId: proxies[1].id },
    { name: 'Personal · Everyday', group: 'Personal', tags: ['Personal'], color: '#80c4a2', locale: 'en-GB' },
    { name: 'Mobile · APAC', group: 'Research', tags: ['Testing'], color: '#dbb77c', proxyId: proxies[2].id },
  ]) profiles.push(await invoke('profile.save', { startupUrls: [], timezone: 'Asia/Kathmandu', ...record }));
  const archived = await invoke('profile.save', { name: 'Archived · Previous project', startupUrls: [], group: 'Studio' });
  await invoke('profile.trash', { ids: [archived.id] });
  await page.getByRole('button', { name: 'Studio · Google', exact: true }).click();
  await page.getByRole('complementary', { name: 'Selected profile details' }).getByRole('heading', { name: 'Studio · Google', exact: true }).waitFor();
  await fit('Profiles');
  await capture('profiles');

  // Selection cannot silently carry over into hidden groups or searches.
  await page.getByRole('checkbox', { name: 'Select Studio · Google', exact: true }).check();
  await page.getByRole('combobox', { name: 'Filter by group', exact: true }).selectOption('Personal');
  await page.waitForFunction(() => !document.querySelector('.bulk-bar'));
  assert.equal(await page.locator('.profile-row').count(), 1);
  await page.getByRole('combobox', { name: 'Filter by group', exact: true }).selectOption('');

  await page.keyboard.press('Control+k');
  await page.getByRole('dialog', { name: 'Command search', exact: true }).waitFor();
  await capture('commands');
  await page.getByRole('combobox', { name: 'Search commands, profiles, and proxies' }).fill('Developer API');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Developer API', exact: true }).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await capture('api');
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands, profiles, and proxies' }).fill('Studio · Google');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: 'Edit profile', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Profile name', exact: true }).inputValue(), 'Studio · Google');
  await dialogFit();
  await capture('profile-dialog');
  await page.getByRole('tab', { name: 'Advanced', exact: true }).click();
  await dialogFit();
  await page.getByRole('tab', { name: /Extensions/ }).click();
  await dialogFit();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await navigate('Proxies');
  await capture('proxies');
  await page.getByRole('button', { name: 'Add proxy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Quick proxy input', exact: true }).fill('socks5://username:password@proxy.example:1080');
  await dialogFit();
  await capture('proxy-dialog');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await navigate('Extensions');
  await capture('extensions');
  await navigate('Cloud sync');
  await capture('sync-disconnected');
  await page.getByRole('button', { name: 'Configure sync', exact: true }).click();
  await dialogFit();
  await capture('sync-dialog');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await invoke('sync.configure', { provider: 'folder', folder: path.join(dataDir, 'test-cloud'), passphrase: 'isolated-test-passphrase', autoSync: false });
  await invoke('sync.push', { id: profiles[1].id });
  await page.getByRole('button', { name: 'Browse remote profiles', exact: true }).click();
  await page.getByRole('heading', { name: /Remote snapshots/ }).waitFor();
  await fit('Connected sync');
  await capture('sync');
  await navigate('Activity log');
  await capture('activity');
  await navigate('Trash');
  await page.getByRole('combobox', { name: 'Filter by group', exact: true }).selectOption('Studio');
  assert.equal(await page.getByRole('combobox', { name: 'Filter by group', exact: true }).inputValue(), 'Studio');
  await page.getByRole('button', { name: 'Archived · Previous project', exact: true }).waitFor();
  await page.getByRole('combobox', { name: 'Filter by group', exact: true }).selectOption('');
  await capture('trash');
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('heading', { name: 'Trash is empty', exact: true }).waitFor();
  await navigate('Settings');
  await capture('settings');
  await page.getByRole('button', { name: 'Light', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await navigate('Browser profiles');
  await capture('light');

  // Validate every screen at the supported minimum window dimensions.
  await desktop.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1000, 680); });
  for (const label of ['Browser profiles', 'Proxies', 'Extensions', 'Cloud sync', 'Developer API', 'Activity log', 'Trash', 'Settings']) await navigate(label);
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await navigate('Browser profiles');
  await capture('compact');
  await page.getByTestId('new-profile').click();
  await dialogFit();
  await capture('compact-dialog');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('textbox', { name: 'Quick proxy bar', exact: true }).fill('127.0.0.1:8888');
  await page.locator('.quick-proxy-bar').getByRole('button', { name: 'Add proxy', exact: true }).click();
  await page.getByRole('dialog', { name: 'Add a proxy', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Proxy host', exact: true }).inputValue(), '127.0.0.1');
  await dialogFit();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(logs.length, 0, `Renderer errors: ${logs.join('\n')}`);
  console.log('PASS: All 8 screens, profile inspector, group/selection filtering, Ctrl+K navigation and profile editing, all dialogs, quick proxy bar, local encrypted sync, Trash restore, light/dark themes and minimum-size layout. No renderer errors.');
  console.log('Screenshots: docs/screenshots/orbis-raycast-*.png');
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(outputDir, 'design-failure.png'), animations: 'disabled' }).catch(() => {}); }
  throw error;
} finally { await desktop?.close().catch(() => {}); }
