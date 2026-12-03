import {createHash,createPublicKey,verify} from 'node:crypto';
import AdmZip from 'adm-zip';

const LIMIT=30*1024*1024;
function fields(data:Buffer):Map<number,Buffer[]>{
  let offset=0;const out=new Map<number,Buffer[]>();
  const integer=()=>{let value=0,shift=0;for(let i=0;i<5;i++){if(offset>=data.length)throw new Error('Truncated CRX header');const byte=data[offset++];value+=(byte&127)*2**shift;if(!(byte&128))return value;shift+=7;}throw new Error('Invalid CRX header integer');};
  while(offset<data.length){const tag=integer(),wire=tag&7,key=Math.floor(tag/8);if(wire===2){const length=integer();if(offset+length>data.length)throw new Error('Invalid CRX header');const values=out.get(key)??[];values.push(data.subarray(offset,offset+length));out.set(key,values);offset+=length;}else if(wire===0)integer();else if(wire===1)offset+=8;else if(wire===5)offset+=4;else throw new Error('Unsupported CRX header field');if(offset>data.length)throw new Error('Truncated CRX header');}
  return out;
}
const extensionId=(bytes:Buffer)=>[...bytes].map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join('');
export function decodeExtensionPackage(bytes:Buffer,expectedId?:string):{zip:AdmZip;publicKey?:string;storeId?:string}{
  if(bytes.length>LIMIT)throw new Error('Extension package must be smaller than 30 MB');
  let archive=bytes,publicKey:string|undefined,storeId:string|undefined;
  if(bytes.subarray(0,4).toString()==='Cr24'){
    if(bytes.length<12||bytes.readUInt32LE(4)!==3)throw new Error('Use a signed CRX3 package or a ZIP archive');
    const size=bytes.readUInt32LE(8);if(size>1024*1024||12+size>=bytes.length)throw new Error('Invalid CRX header size');
    const header=fields(bytes.subarray(12,12+size)),signed=header.get(10000)?.[0];if(!signed)throw new Error('Missing signed CRX header');
    const id=fields(signed).get(1)?.[0];if(id?.length!==16)throw new Error('Invalid CRX identity');storeId=extensionId(id);
    if(expectedId&&storeId!==expectedId)throw new Error('The extension package does not match the requested Web Store identity');
    archive=bytes.subarray(12+size);const length=Buffer.alloc(4);length.writeUInt32LE(signed.length);
    const message=Buffer.concat([Buffer.from('CRX3 SignedData\0'),length,signed,archive]);
    for(const [kind,proofs] of header){if(kind!==2&&kind!==3)continue;for(const data of proofs){
      const proof=fields(data),key=proof.get(1)?.[0],signature=proof.get(2)?.[0];if(!key||!signature)throw new Error('Invalid CRX signature proof');
      let valid=false;try{valid=verify('sha256',message,createPublicKey({key,format:'der',type:'spki'}),signature);}catch{}
      if(!valid)throw new Error('Extension package signature verification failed');
      if(createHash('sha256').update(key).digest().subarray(0,16).equals(id))publicKey=key.toString('base64');
    }}
    if(!publicKey)throw new Error('The extension publisher signature does not match its identity');
  }else if(expectedId)throw new Error('The Web Store did not return a signed CRX3 package');
  const zip=new AdmZip(archive),entries=zip.getEntries();if(entries.length>15000)throw new Error('Extension archive has too many files');let expanded=0;
  for(const entry of entries){const name=entry.entryName.replaceAll('\\','/');expanded+=entry.header.size;if(expanded>LIMIT||name.startsWith('/')||name.split('/').includes('..')||name.includes(':')||name.includes('\0')||((entry.header.attr>>>16)&0xf000)===0xa000)throw new Error('Unsafe extension archive');}
  if(!zip.getEntry('manifest.json')){
    const manifests=entries.filter(e=>/^[^/]+\/manifest\.json$/.test(e.entryName));if(manifests.length!==1)throw new Error('The extension archive needs one manifest.json at its root');
    const prefix=manifests[0].entryName.slice(0,-'manifest.json'.length),flat=new AdmZip();for(const entry of entries)if(entry.entryName.startsWith(prefix)&&!entry.isDirectory)flat.addFile(entry.entryName.slice(prefix.length),entry.getData());return {zip:flat,publicKey,storeId};
  }
  return {zip,publicKey,storeId};
}
export function webStoreId(input:string):string{
  if(/^[a-p]{32}$/.test(input))return input;
  let url:URL;try{url=new URL(input);}catch{throw new Error('Paste a Chrome Web Store extension URL or ID');}
  if(url.protocol!=='https:'||!['chromewebstore.google.com','chrome.google.com'].includes(url.hostname))throw new Error('Use an official Chrome Web Store URL');
  const id=url.pathname.split('/').filter(Boolean).at(-1);if(!id||!/^[a-p]{32}$/.test(id))throw new Error('The Web Store URL does not contain a valid extension ID');return id;
}
export async function downloadExtension(id:string):Promise<Buffer>{
  if(!/^[a-p]{32}$/.test(id))throw new Error('Invalid Web Store extension ID');
  const url=new URL('https://clients2.google.com/service/update2/crx');url.search=new URLSearchParams({response:'redirect',prodversion:'153.0.8010.52',acceptformat:'crx3',x:`id=${id}&installsource=ondemand&uc`}).toString();
  const response=await fetch(url,{signal:AbortSignal.timeout(45000)});if(!response.ok)throw new Error(`The Web Store download failed (${response.status})`);
  const reader=response.body?.getReader();if(!reader)throw new Error('The Web Store returned an empty package');
  const chunks:Uint8Array[]=[];let size=0;while(true){const value=await reader.read();if(value.done)break;size+=value.value.length;if(size>LIMIT){await reader.cancel();throw new Error('Extension download exceeds 30 MB');}chunks.push(value.value);}return Buffer.concat(chunks);
}
