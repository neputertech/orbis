import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';
const version='153.0.8010.52';
const sha256='41eab9357d1b28d1337f7fb796e1103e531421af4187e9458b6051a87e60ca38';
const url=`https://github.com/iBugCode/veilbrowser/releases/download/v0.10.27/veil-chromium-${version}-win-x64.zip`;
if(process.platform!=='win32')throw Error('The pinned native engine is currently validated for Windows x64 only.');
const archiveArg=process.argv.indexOf('--archive');
const archive=path.resolve(archiveArg>=0?process.argv[archiveArg+1]:`tools/engine-research/downloads/veil-chromium-${version}-win-x64.zip`);
await fs.mkdir(path.dirname(archive),{recursive:true});
try{await fs.access(archive);}catch{const response=await fetch(url);if(!response.ok)throw Error(`Engine download failed: ${response.status}`);await fs.writeFile(archive,new Uint8Array(await response.arrayBuffer()));}
const bytes=await fs.readFile(archive);if(createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error('Engine archive checksum mismatch. Nothing was installed.');
const target=path.resolve('runtime/fingerprint');await fs.mkdir(target,{recursive:true});
const zip=new AdmZip(bytes);for(const entry of zip.getEntries()){const p=entry.entryName.replaceAll('\\','/');if(p.startsWith('/')||p.split('/').includes('..')||p.includes(':'))throw Error('Unsafe engine archive entry');}
zip.extractAllTo(target,true);
// The upstream portable archive omitted this required Windows side-by-side assembly.
await fs.writeFile(path.join(target,`${version}.manifest`),`<?xml version="1.0" encoding="UTF-8"?><assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><assemblyIdentity type="win32" name="${version}" version="${version}"/><file name="chrome.dll"/></assembly>`);
const executableSha256=createHash('sha256').update(await fs.readFile(path.join(target,'chrome.exe'))).digest('hex');
await fs.writeFile(path.join(target,'orbis-engine.json'),JSON.stringify({engine:'veil-chromium',version,sourceTag:'v0.10.27',archiveSha256:sha256,executableSha256,source:'https://github.com/iBugCode/veilbrowser/tree/v0.10.27',modifications:['Added missing Windows assembly manifest; Orbis profile launchers have separate icon and version resources. Native fingerprint code is unchanged.']},null,2));
console.log(`Installed native engine ${version}; verified SHA-256 ${sha256}`);
