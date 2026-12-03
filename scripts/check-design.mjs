import { chromium } from 'playwright-core';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ executablePath:path.resolve('runtime/browser/chromium-1254/chrome-win64/chrome.exe'), headless:true, chromiumSandbox:true });
try {
  const page = await browser.newPage({ viewport:{width:1024,height:950} }); const errors=[];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(path.resolve('.test-data/orbis-design-preview.html')).href);
  const frame = page.frameLocator('iframe');
  await frame.locator('#orbis-design-directions').waitFor();
  const next = frame.getByRole('button', {name:/^Next/i});
  console.log('Carousel next controls:',await next.count());
  for (const name of ['Raycast','Linear','IBM Carbon']) {
    const variant=frame.locator(`[data-variant="${name}"]`);
    if(!await variant.isVisible() && await next.count())await next.first().click();
    if(!await variant.isVisible()) {
      await frame.locator('[data-variant]').evaluateAll((nodes,name)=>nodes.forEach(node=>node.hidden=node.getAttribute('data-variant')!==name),name);
    }
    const field=variant.locator('.o-search input');await field.fill('Research');
    assert.equal(await variant.locator('[data-name="Studio"]').isVisible(),false);
    assert.equal(await variant.locator('[data-name="Research"]').isVisible(),true);await field.fill('');
    await variant.locator('.o-launch').first().click();assert.match(await variant.locator('.o-launch').first().innerText(),/Stop/);
    await variant.locator('.o-launch').first().click();
    await variant.locator('.o-quick input').fill('proxy.example:8080');await variant.locator('.o-use-proxy').click();
    assert.match(await variant.locator('.o-quick-result').innerText(),/recognized/);
    const slug=name.toLowerCase().replaceAll(' ','-');
    await page.screenshot({path:`docs/screenshots/design-${slug}.png`,fullPage:true});
    for(const width of [1024,736,320]) {
      await page.setViewportSize({width,height:1000});
      const geometry=await variant.evaluate(element=>({width:element.getBoundingClientRect().width,scroll:element.scrollWidth}));
      assert.ok(geometry.scroll<=geometry.width+1,`${name} overflows at ${width}: ${JSON.stringify(geometry)}`);
    }
    await page.setViewportSize({width:1024,height:950});
  }
  assert.deepEqual(errors,[]);console.log('PASS: Three design previews render without runtime errors; search, launch toggle and quick-input preview work; no overflow at 1024/736/320px.');
}finally{await browser.close();}
