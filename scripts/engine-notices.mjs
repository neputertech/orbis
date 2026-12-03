import {chromium} from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';
const root=process.argv[2]||'runtime/fingerprint';
const browser=await chromium.launch({executablePath:path.resolve(root,'chrome.exe'),headless:true,chromiumSandbox:true});
try{const page=await browser.newPage();await page.goto('chrome://credits');await page.waitForFunction(()=>document.body.textContent.length>100000);const text=await page.locator('body').textContent();if(!text.includes('Redistribution')||!text.includes('Copyright'))throw Error('Native Chromium credits did not include license notices');await fs.writeFile(path.join(root,'LICENSES.chromium.txt'),text);console.log(JSON.stringify({licenseCharacters:text.length,source:'Bundled native Chromium chrome://credits'}));}finally{await browser.close();}
