// Launches the built app, opens the Automation page and the new dialogs, and saves screenshots to docs/screenshots.
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const dataDir = path.resolve('.test-data/automation-smoke-' + Date.now());
const shots = path.resolve('docs/screenshots'); fs.mkdirSync(shots, { recursive: true });
const desktop = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: path.resolve('.'), env: { ...process.env, ORBIS_DATA_DIR: dataDir, ORBIS_TEST: '1' }, timeout: 45000 });
try {
  const page = await desktop.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForSelector('[data-testid="new-profile"]');
  const invoke = (command, payload) => page.evaluate(([c, p]) => window.orbis.invoke(c, p), [command, payload]);
  for (const name of ['Shop account', 'Ads account', 'Mail account']) await invoke('profile.quick', { name });
  await invoke('scenario.save', { name: 'Daily warm-up', description: 'Search, read and log the title', variables: { query: 'weather today' }, steps: [
    { type: 'open_url', params: { url: 'https://www.bing.com', waitUntil: 'load' } },
    { type: 'type_text', params: { target: 'element', by: 'css', selector: 'textarea[name=q]', text: '{{query}}', clear: true, minDelay: 60, maxDelay: 180 } },
    { type: 'press_key', params: { key: 'Enter', times: 1 } },
    { type: 'wait', params: { min: 2, max: 4 } },
    { type: 'loop', params: { mode: 'count', count: 3, max: 10 }, children: [{ type: 'scroll', params: { mode: 'by', pixels: 700 } }, { type: 'wait', params: { min: 1, max: 2 } }] },
    { type: 'if', params: { condition: 'element_exists', by: 'css', selector: '#b_results' }, children: [{ type: 'get_text', params: { by: 'css', selector: 'h2', variable: 'first' } }], elseChildren: [{ type: 'set_status', params: { status: 'Check' } }] },
    { type: 'write_file', params: { file: 'titles.csv', text: '{{profile_name}},{{first}}', append: true } },
  ] });
  await page.getByRole('button', { name: 'Automation' }).click();
  await page.getByRole('tab', { name: 'Scenarios' }).click();
  await page.getByText('Daily warm-up').waitFor();
  await page.screenshot({ path: path.join(shots, 'orbis-scenarios.png') });
  await page.getByRole('button', { name: 'Daily warm-up', exact: true }).click();
  await page.getByRole('button', { name: /^Step 6:/ }).click();
  await page.screenshot({ path: path.join(shots, 'orbis-scenario-editor.png') });
  // Add a block from the palette and check it lands after the selected step.
  await page.getByRole('complementary', { name: 'Blocks' }).getByRole('button', { name: 'Pause', exact: true }).click();
  assert.ok(await page.getByRole('button', { name: /^Step 7: Pause/ }).isVisible());
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Cancel' }).last().click();
  await page.getByRole('tab', { name: 'Synchronizer' }).click();
  await page.getByRole('radio', { name: 'Shop account' }).check();
  await page.getByRole('listbox', { name: 'Follower profiles' }).getByRole('checkbox', { name: 'Ads account' }).check();
  await page.screenshot({ path: path.join(shots, 'orbis-synchronizer.png') });
  await page.getByRole('tab', { name: 'Cookie Robot' }).click();
  await page.getByRole('button', { name: 'Run Cookie Robot' }).click();
  await page.getByRole('button', { name: 'Add popular sites' }).click();
  await page.screenshot({ path: path.join(shots, 'orbis-cookie-robot.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Developer API' }).click();
  await page.getByText('MCP server for AI agents').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, 'orbis-mcp.png') });
  await page.getByRole('button', { name: 'Proxies' }).click();
  await page.getByRole('button', { name: 'Add proxy' }).click();
  await page.getByRole('button', { name: 'SSH', exact: true }).click();
  await page.screenshot({ path: path.join(shots, 'orbis-ssh-proxy.png') });
  console.log('Automation smoke passed; screenshots in docs/screenshots');
} finally { await desktop.close().catch(() => {}); }
