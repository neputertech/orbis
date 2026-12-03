import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';

const dataDir = path.resolve('.test-data/proxy-ui-' + randomUUID());
const output = path.resolve('docs/screenshots'); fs.mkdirSync(output, { recursive: true });
async function closedPort() { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port; }
const port = await closedPort(), otherPort = await closedPort();
const address = `socks5://preview:p%40ss%3Aword@127.0.0.1:${port}`;
const desktop = await electron.launch({ executablePath: process.env.ORBIS_EXECUTABLE || electronPath, args: process.env.ORBIS_EXECUTABLE ? [] : ['.'], cwd: path.resolve('.'), env: { ...process.env, ORBIS_DATA_DIR: dataDir, ORBIS_TEST: '1' }, timeout: 45000 });
try {
  const page = await desktop.firstWindow(); const errors = []; page.on('pageerror', error => errors.push(error.message));
  async function checkedProxies(count) {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => window.orbis.invoke('bootstrap'));
      if (state.proxies.length === count && state.proxies.every(proxy => ['error','healthy'].includes(proxy.lastCheck.status))) return state;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error('Automatic proxy verification did not finish.');
  }
  await page.waitForFunction(() => !!window.orbis);
  await page.getByRole('button', { name: 'Proxies', exact: true }).click();
  await page.getByRole('button', { name: 'Add proxy', exact: true }).click();
  await page.getByLabel('Quick proxy input', { exact: true }).fill(address);
  assert.equal(await page.getByLabel('Proxy host', { exact: true }).inputValue(), '127.0.0.1');
  assert.equal(await page.getByLabel('Proxy port', { exact: true }).inputValue(), String(port));
  assert.equal(await page.getByLabel('Proxy username', { exact: true }).inputValue(), 'preview');
  assert.equal(await page.getByLabel('Proxy password', { exact: true }).inputValue(), 'p@ss:word');
  assert.equal(await page.getByRole('button', { name: 'SOCKS5', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('switch', { name: 'Verify after saving', exact: true }).getAttribute('aria-checked'), 'true');
  await page.getByLabel('Quick proxy input', { exact: true }).fill('invalid-proxy');
  assert.equal(await page.getByRole('button', { name:'Add & verify', exact:true }).isDisabled(), true, 'An invalid new paste must not save the previous valid address');
  await page.getByLabel('Quick proxy input', { exact: true }).fill(address);
  await page.screenshot({ path: path.join(output, 'orbis-quick-proxy.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Add & verify', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const single = await checkedProxies(1);
  assert.equal(single.proxies[0].lastCheck.status, 'error');
  assert.equal(single.proxies[0].hasPassword, true); assert.equal('password' in single.proxies[0], false);
  assert.ok(single.proxies[0].lastCheck.checkedAt, 'Automatic real check must run without clicking Check');
  await page.getByRole('button', { name: 'Add proxy', exact: true }).click();
  const lines = [address, `http://127.0.0.1:${otherPort}`, `127.0.0.1:${otherPort}`].join('\n');
  // Exercise the actual paste event without replacing the user's system clipboard.
  await page.getByLabel('Quick proxy input', { exact: true }).evaluate((field, text) => {
    const data = new DataTransfer(); data.setData('text/plain', text);
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, lines);
  await page.getByRole('dialog', { name: 'Import proxies', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Proxy list', { exact: true }).inputValue(), lines);
  await page.getByText('3 proxies recognized', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'orbis-bulk-proxy.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Import & verify', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const bulk = await checkedProxies(2); assert.ok(bulk.proxies.every(proxy => proxy.lastCheck.status === 'error'));
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log('PASS: Quick input fills protocol/host/port/credentials; single and bulk imports automatically verify; failures remain saved; multiline paste switches modes; duplicates skipped; no renderer errors.');
} catch (error) {
  const page = await desktop.firstWindow(); console.log(await page.locator('body').innerText());
  await page.screenshot({ path: path.join(output, 'proxy-smoke-failure.png') }); throw error;
} finally { await desktop.close(); }
