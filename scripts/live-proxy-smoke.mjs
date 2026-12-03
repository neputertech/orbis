import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { _electron as electron, chromium } from 'playwright-core';
import electronPath from 'electron';

// Live check against a real proxy you supply, e.g.
//   $env:ORBIS_LIVE_PROXY = 'http://user:pass@proxy.example:8080'; npm run test:proxy:live
// Results and screenshots can show the proxy's exit IP, so they are written under .test-data/ (never committed).
const proxyAddress = process.env.ORBIS_LIVE_PROXY;
if (!proxyAddress) { console.error('Set ORBIS_LIVE_PROXY to a proxy address to run the live proxy test.'); process.exit(1); }
const dataDir = path.resolve('.test-data/live-proxy-' + randomUUID());
const output = path.resolve('.test-data/live-proxy-output'), reportDir = output;
await fs.mkdir(output, { recursive: true });
const desktop = await electron.launch({ executablePath: process.env.ORBIS_EXECUTABLE || electronPath, args: process.env.ORBIS_EXECUTABLE ? [] : ['.'], cwd: path.resolve('.'),
  env: { ...process.env, ORBIS_DATA_DIR: dataDir, ORBIS_TEST: '1' }, timeout: 45000 });
let page;
try {
  page = await desktop.firstWindow(); const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: /Browser profiles/ }).waitFor();
  const invoke = (command, payload) => page.evaluate(({ command, payload }) => window.orbis.invoke(command, payload), { command, payload });
  await invoke('settings.save', { apiEnabled: false });
  await page.getByRole('button', { name: 'Proxies', exact: true }).click();
  await page.getByRole('button', { name: 'Add proxy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Quick proxy input', exact: true }).fill(proxyAddress);
  await page.getByRole('textbox', { name: 'Proxy name', exact: true }).fill('live-proxy');
  await page.getByRole('status', { name: 'Proxy verification result' }).getByText('Connection verified', { exact: true }).waitFor({ timeout: 50000 });
  const summary = await page.getByTestId('proxy-preview-result').innerText();
  assert.ok(/\d+\.\d+\.\d+\.\d+|[a-f0-9]+:[a-f0-9:]+/i.test(summary));
  assert.equal((await invoke('bootstrap')).proxies.length, 0, 'Inline checking must not save an unsaved proxy');
  await page.screenshot({ path: path.join(output, 'live-inline-verified.png'), animations: 'disabled' });
  console.log('PASS: Live proxy verified with IP/location details before saving.');

  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const closedPort = server.address().port; await new Promise(resolve => server.close(resolve));
  await page.getByRole('textbox', { name: 'Quick proxy input', exact: true }).fill(`http://127.0.0.1:${closedPort}`);
  assert.equal(await page.getByText('Connection verified', { exact: true }).count(), 0, 'Changing fields must clear the old success immediately');
  await page.getByText('Connection check failed', { exact: true }).waitFor({ timeout: 50000 });
  assert.equal(await page.getByTestId('proxy-preview-result').locator('code').count(), 0);
  await page.getByRole('textbox', { name: 'Quick proxy input', exact: true }).fill('invalid-proxy');
  assert.equal(await page.getByRole('button', { name: 'Add & verify', exact: true }).isDisabled(), true);
  assert.equal(await page.getByTestId('proxy-preview-result').count(), 0);
  await page.getByRole('textbox', { name: 'Quick proxy input', exact: true }).fill(proxyAddress);
  await page.getByText('Connection verified', { exact: true }).waitFor({ timeout: 50000 });
  await page.getByRole('button', { name: 'Add & verify', exact: true }).click();
  let saved;
  for (let attempt = 0; attempt < 250; attempt++) { saved = (await invoke('bootstrap')).proxies[0]; if (saved?.lastCheck.status === 'healthy') break; await new Promise(resolve => setTimeout(resolve, 200)); }
  assert.equal(saved?.lastCheck.status, 'healthy', JSON.stringify(saved?.lastCheck)); assert.equal(saved.name, 'live-proxy');
  await page.screenshot({ path: path.join(output, 'live-saved-proxy.png'), animations: 'disabled' });
  console.log('PASS: Invalid/refused proxies cannot show an old success. Saved live proxy also verifies.');

  await page.getByRole('button', { name: 'Browser profiles', exact: true }).click(); await page.getByTestId('new-profile').click();
  await page.getByRole('textbox', { name: 'Profile name', exact: true }).fill('live-profile');
  await page.getByLabel('Profile group', { exact: true }).fill('Proxy verification');
  await page.getByRole('button', { name: 'Saved proxy', exact: true }).click();
  await page.getByRole('combobox', { name: 'Profile proxy', exact: true }).selectOption(saved.id);
  await page.getByRole('textbox', { name: 'Start pages', exact: true }).fill('https://www.google.com/\nhttps://ip-api.com/');
  await page.getByRole('button', { name: 'Create profile', exact: true }).click();
  await page.getByRole('button', { name: 'Launch live-profile', exact: true }).click();
  await page.getByRole('button', { name: 'Stop live-profile', exact: true }).waitFor({ timeout: 60000 });
  const state = await invoke('bootstrap'), profile = state.profiles.find(item => item.name === 'live-profile'), runtime = state.runtime.find(item => item.id === profile.id);
  assert.equal(profile.proxyId, saved.id);
  const browser = await chromium.connectOverCDP(runtime.endpoint, { noDefaults: true }), context = browser.contexts()[0];
  const tabs = [];
  for (const hostname of ['google.com', 'ip-api.com']) {
    const tab = context.pages().find(tab => { try { return new URL(tab.url()).hostname.endsWith(hostname); } catch { return false; } });
    assert.ok(tab, `Missing ${hostname} tab`);
    const response = await tab.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    assert.ok(response && response.status() >= 200 && response.status() < 400, `${hostname} returned ${response?.status()}`);
    const body = await tab.locator('body').innerText(); assert.ok(!/ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_SOCKS_CONNECTION_FAILED/.test(body));
    tabs.push({ url: tab.url(), title: await tab.title(), status: response.status(), verificationPage: /captcha|unusual traffic/i.test(body) });
    await tab.screenshot({ path: path.join(output, hostname === 'google.com' ? 'live-google.png' : 'live-ip-api.png'), animations: 'disabled' });
  }
  const diagnostic = await context.newPage();
  const response = await diagnostic.goto('https://ipinfo.io/json', { timeout: 30000, waitUntil: 'domcontentloaded' });
  assert.ok(response?.ok()); const browserIp = await response.json(); assert.ok(net.isIP(browserIp.ip));
  await diagnostic.close();
  await page.screenshot({ path: path.join(output, 'live-profile-running.png'), animations: 'disabled' });
  assert.equal(errors.length, 0, errors.join('\n'));
  await fs.writeFile(path.join(reportDir, 'live-proxy-results.json'), JSON.stringify({ checkedAt: new Date().toISOString(), executable: process.env.ORBIS_EXECUTABLE || 'development Electron', proxy: { name: 'live-proxy' }, inline: summary, saved: saved.lastCheck, browserIp, tabs, invalidation: 'passed', rendererErrors: errors }, null, 2));
  await invoke('profile.stop', { id: profile.id });
  console.log('PASS: live-profile opened Google and ip-api.com in separate tabs through its assigned proxy. Results:', reportDir);
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'live-proxy-failure.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally { await desktop.close(); }
