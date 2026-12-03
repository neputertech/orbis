import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import AdmZip from 'adm-zip';
import {decodeExtensionPackage,webStoreId} from '../app/extension-package';

const integer=(n:number)=>{const out=[];do{let b=n&127;n=Math.floor(n/128);if(n)b|=128;out.push(b);}while(n);return Buffer.from(out);};
const field=(id:number,b:Buffer)=>Buffer.concat([integer(id*8+2),integer(b.length),b]);
test('CRX3 packages require a valid publisher signature and the requested identity',()=>{
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});const key=publicKey.export({format:'der',type:'spki'}) as Buffer;
  const id=createHash('sha256').update(key).digest().subarray(0,16),expected=[...id].map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join('');
  const zip=new AdmZip();zip.addFile('manifest.json',Buffer.from('{"manifest_version":3,"name":"Fixture","version":"1"}'));const archive=zip.toBuffer();
  const signed=field(1,id),length=Buffer.alloc(4);length.writeUInt32LE(signed.length);
  const signature=sign('sha256',Buffer.concat([Buffer.from('CRX3 SignedData\0'),length,signed,archive]),privateKey);
  const header=Buffer.concat([field(2,Buffer.concat([field(1,key),field(2,signature)])),field(10000,signed)]);
  const prefix=Buffer.alloc(12);prefix.write('Cr24');prefix.writeUInt32LE(3,4);prefix.writeUInt32LE(header.length,8);const crx=Buffer.concat([prefix,header,archive]);
  assert.equal(decodeExtensionPackage(crx,expected).publicKey,key.toString('base64'));
  assert.throws(()=>decodeExtensionPackage(crx,'a'.repeat(32)),/identity/);
  const changed=Buffer.from(crx);changed[changed.length-1]^=1;assert.throws(()=>decodeExtensionPackage(changed,expected),/signature/);
});
test('extension archives flatten one wrapper folder and Web Store links reject unrelated origins',()=>{
  const zip=new AdmZip();zip.addFile('extension/manifest.json',Buffer.from('{}'));zip.addFile('extension/script.js',Buffer.from('/* data */'));
  assert.ok(decodeExtensionPackage(zip.toBuffer()).zip.getEntry('manifest.json'));
  const id='a'.repeat(32);assert.equal(webStoreId('https://chromewebstore.google.com/detail/test/'+id+'?hl=en'),id);
  assert.throws(()=>webStoreId('https://example.com/detail/'+id),/official/);
});
