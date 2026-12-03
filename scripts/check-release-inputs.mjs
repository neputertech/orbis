import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const root=path.resolve('runtime/fingerprint'),metadata=JSON.parse(await fs.readFile(path.join(root,'orbis-engine.json'),'utf8'));
const pinned='41eab9357d1b28d1337f7fb796e1103e531421af4187e9458b6051a87e60ca38';
if(metadata.version!=='153.0.8010.52'||metadata.archiveSha256!==pinned)throw Error('Unexpected native engine. Review and pin its source and license before packaging.');
const hash=async(file)=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
if(await hash(path.join(root,'chrome.exe'))!==metadata.executableSha256)throw Error('Native executable checksum mismatch');
const manifest=await fs.readFile(path.join(root,'153.0.8010.52.manifest'),'utf8');if(!manifest.includes('<file name="chrome.dll"/>')||manifest.includes('language="*"'))throw Error('Invalid Windows assembly manifest');
const credits=await fs.stat(path.join(root,'LICENSES.chromium.txt'));if(credits.size<100000)throw Error('Run node scripts/engine-notices.mjs before packaging.');
for(const name of ['Veil-MIT.txt','Chromium-BSD.txt','Engine-fonts-OFL.txt','Resedit-MIT.txt','PE-library-MIT.txt','Inter-OFL.txt']){if((await fs.stat(path.resolve('assets/licenses',name))).size<500)throw Error(`Missing license: ${name}`);}
console.log(JSON.stringify({version:metadata.version,archiveSha256:pinned,executableSha256:metadata.executableSha256,chromeDllSha256:await hash(path.join(root,'chrome.dll')),creditsBytes:credits.size}));
const extended=path.resolve('runtime/fingerprint-extended'),extra=JSON.parse(await fs.readFile(path.join(extended,'orbis-engine.json'),'utf8'));
if(extra.engine!=='clearcote-open'||extra.version!=='151.0.7922.108'||extra.archiveSha256!=='a3e3455c4c2da6187c9224563d99651a0cfd1a2bac5f70c2f9a19366c4c541cd')throw Error('Unexpected extended native engine');
if(await hash(path.join(extended,'chrome.exe'))!==extra.executableSha256)throw Error('Extended native executable checksum mismatch');
if((await fs.stat(path.join(extended,'LICENSES.chromium.txt'))).size<100000)throw Error('Missing extended native engine notices');
for(const name of ['Clearcote-BSD.txt','Playwright-Apache-2.0.txt'])if((await fs.stat(path.resolve('assets/licenses',name))).size<500)throw Error(`Missing license: ${name}`);
console.log(JSON.stringify({extendedVersion:extra.version,executableSha256:extra.executableSha256,chromeDllSha256:await hash(path.join(extended,'chrome.dll'))}));
