import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { NtExecutable, NtExecutableResource } from 'pe-library';
import { Data, Resource } from 'resedit';
import type { Profile } from '../shared/types';

/** Original browser code stays intact. Only MIT-licensed PE branding resources change. */
export function brandedExecutable(source:string,dataDir:string,profile:Profile,iconPath:string):string {
  if(process.platform!=='win32'||!profile.fingerprint?.substituteProfile)return source;
  const metadata=fs.readFileSync(path.join(path.dirname(source),'orbis-engine.json'));
  const stamp=createHash('sha256').update(fs.readFileSync(source)).update(metadata).digest('hex').slice(0,16);
  const directory=path.join(dataDir,'engines',stamp);
  const marker=path.join(directory,'.complete');
  if(!fs.existsSync(marker)){
    fs.mkdirSync(directory,{recursive:true});
    const copy=(from:string,to:string)=>{for(const entry of fs.readdirSync(from,{withFileTypes:true})){
      if(entry.isSymbolicLink())throw new Error('Native browser engine cannot contain links');
      const a=path.join(from,entry.name),b=path.join(to,entry.name);
      if(entry.isDirectory()){fs.mkdirSync(b,{recursive:true});copy(a,b);}else if(entry.isFile()&&!fs.existsSync(b)){try{fs.linkSync(a,b);}catch{fs.copyFileSync(a,b);}}
    }};
    copy(path.dirname(source),directory);fs.writeFileSync(marker,stamp);
  }
  const title=profile.fingerprint.hideProfileName?'Orbis':`${profile.name} · Orbis`;
  const brandingKey=createHash('sha256').update(title).update(fs.readFileSync(iconPath)).digest('hex').slice(0,10);
  const destination=path.join(directory,`orbis-${profile.id}-${brandingKey}.exe`);
  if(fs.existsSync(destination))return destination;
  const exe=NtExecutable.from(fs.readFileSync(source),{ignoreCert:true});const resources=NtExecutableResource.from(exe);
  const icon=Data.IconFile.from(fs.readFileSync(iconPath));
  for(const group of Resource.IconGroupEntry.fromEntries(resources.entries))Resource.IconGroupEntry.replaceIconsForResource(resources.entries,group.id,group.lang,icon.icons.map(i=>i.data));
  for(const version of Resource.VersionInfo.fromEntries(resources.entries)){
    for(const lang of version.getAllLanguagesForStringValues())version.setStringValues(lang,{ProductName:'Orbis Browser',FileDescription:title,CompanyName:'Orbis',InternalName:'OrbisBrowser',OriginalFilename:path.basename(destination)});
    version.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);const temporary=destination+'.tmp';fs.writeFileSync(temporary,Buffer.from(exe.generate()));fs.renameSync(temporary,destination);return destination;
}
