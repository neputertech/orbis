import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';import AdmZip from 'adm-zip';
const version='151.0.7922.108',tag='v0.1.0-pre.25',sha256='a3e3455c4c2da6187c9224563d99651a0cfd1a2bac5f70c2f9a19366c4c541cd';
const archive=path.resolve(`tools/engine-research/downloads/clearcote-${version}-windows-x64.zip`),target=path.resolve('runtime/fingerprint-extended');
const url=`https://github.com/clearcotelabs/clearcote-browser/releases/download/${tag}/clearcote-${version}-windows-x64.zip`;
if(process.platform!=='win32')throw Error('The extended native engine is validated on Windows x64');
await fs.mkdir(path.dirname(archive),{recursive:true});
try{await fs.access(archive);}catch{const response=await fetch(url);if(!response.ok)throw Error(`Extended engine download failed: ${response.status}`);await fs.writeFile(archive,new Uint8Array(await response.arrayBuffer()));}
const bytes=await fs.readFile(archive);if(createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error('Extended engine archive checksum mismatch');
const zip=new AdmZip(bytes);for(const e of zip.getEntries()){const p=e.entryName.replaceAll('\\','/');if(p.startsWith('/')||p.includes(':')||p.split('/').includes('..'))throw Error('Unsafe engine archive');}
await fs.mkdir(target,{recursive:true});zip.extractAllTo(target,true);
const executableSha256=createHash('sha256').update(await fs.readFile(path.join(target,'chrome.exe'))).digest('hex');
await fs.writeFile(path.join(target,'orbis-engine.json'),JSON.stringify({engine:'clearcote-open',version,sourceTag:tag,archiveSha256:sha256,executableSha256,source:`https://github.com/clearcotelabs/clearcote-browser/tree/${tag}`,modifications:[]},null,2));
console.log(JSON.stringify({version,archiveSha256:sha256,executableSha256}));
