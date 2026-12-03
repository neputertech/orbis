import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RemoteProfile } from '../shared/types';

const scrypt = promisify(scryptCallback);
export const MAX_SYNC_BYTES = 64 * 1024 * 1024;
const validId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
export class SyncConflict extends Error { code = 'CONFLICT'; constructor(message = 'The cloud copy changed on another device. Pull it before uploading your changes.') { super(message); } }
export interface EncryptedEnvelope { format: 'orbis-sync'; version: 1; salt: string; iv: string; tag: string; ciphertext: string }
export interface SyncBlob { id: string; name: string; updatedAt: string; revision: string; envelope: EncryptedEnvelope }
export function checkId(id: string): string { if (!validId.test(id)) throw new Error('Invalid profile identifier'); return id; }
export async function encryptSync(value: unknown, passphrase: string): Promise<EncryptedEnvelope> {
  if (passphrase.length < 12) throw new Error('Use a sync passphrase with at least 12 characters');
  const plain = Buffer.from(JSON.stringify(value));
  if (plain.byteLength > MAX_SYNC_BYTES / 1.4) throw new Error('This profile snapshot exceeds the 45 MB sync limit');
  const salt = randomBytes(32), iv = randomBytes(12);
  const key = await scrypt(passphrase, salt, 32) as Buffer;
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('orbis-sync:1'));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { format: 'orbis-sync', version: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
}
export async function decryptSync(envelope: EncryptedEnvelope, passphrase: string): Promise<any> {
  if (!envelope || envelope.format !== 'orbis-sync' || envelope.version !== 1 || typeof envelope.ciphertext !== 'string' || envelope.ciphertext.length > MAX_SYNC_BYTES) throw new Error('Unsupported or oversized encrypted snapshot');
  try {
    const salt = Buffer.from(envelope.salt, 'base64'), iv = Buffer.from(envelope.iv, 'base64'), tag = Buffer.from(envelope.tag, 'base64');
    if (salt.length !== 32 || iv.length !== 12 || tag.length !== 16) throw new Error('Invalid envelope');
    const key = await scrypt(passphrase, salt, 32) as Buffer;
    const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAAD(Buffer.from('orbis-sync:1')); decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
  } catch { throw new Error('Cannot decrypt this snapshot. Check your sync passphrase; the file may also have been altered.'); }
}
export function makeBlob(id: string, name: string, updatedAt: string, envelope: EncryptedEnvelope): SyncBlob {
  return { id: checkId(id), name, updatedAt, revision: createHash('sha256').update(JSON.stringify(envelope)).digest('hex'), envelope };
}
export interface SyncProvider { list(): Promise<RemoteProfile[]>; get(id: string): Promise<SyncBlob | null>; put(blob: SyncBlob, previous: string | null, owner?:string): Promise<void>; lease(id:string,owner:string,release?:boolean):Promise<void> }
function validateBlob(value: any, id: string): SyncBlob {
  if (!value || value.id !== checkId(id) || typeof value.name !== 'string' || typeof value.updatedAt !== 'string' || !/^[a-f0-9]{64}$/.test(value.revision) || !value.envelope) throw new Error('The sync endpoint returned an invalid snapshot');
  if (makeBlob(value.id, value.name, value.updatedAt, value.envelope).revision !== value.revision) throw new Error('Snapshot checksum does not match');
  return value;
}
export class FolderProvider implements SyncProvider {
  constructor(readonly directory: string) { if (!path.isAbsolute(directory)) throw new Error('Choose an absolute sync folder'); }
  private file(id: string): string { return path.join(this.directory, checkId(id) + '.orbis.json'); }
  async list(): Promise<RemoteProfile[]> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const entries = await fs.readdir(this.directory);
    const result: RemoteProfile[] = [];
    for (const file of entries.filter(x => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.orbis\.json$/.test(x))) {
      const id = file.slice(0, -11);
      const blob = await this.get(id);
      if (blob) result.push({ id, name: blob.name, updatedAt: blob.updatedAt, revision: blob.revision, size: (await fs.stat(this.file(id))).size });
    }
    return result.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async get(id: string): Promise<SyncBlob | null> {
    try { const stat = await fs.lstat(this.file(id)); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SYNC_BYTES) throw new Error('Invalid sync snapshot file'); return validateBlob(JSON.parse(await fs.readFile(this.file(id), 'utf8')), id); }
    catch (error: any) { if (error.code === 'ENOENT') return null; throw error; }
  }
  private async currentLease(id:string):Promise<{owner:string;expires:number}|null>{try{const file=this.file(id)+'.lease',stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1000)throw new Error('Invalid profile lease');const value=JSON.parse(await fs.readFile(file,'utf8'));if(typeof value.owner!=='string'||typeof value.expires!=='number')throw new Error('Invalid profile lease');return value.expires>Date.now()?value:null;}catch(error:any){if(error.code==='ENOENT')return null;throw error;}}
  async lease(id:string,owner:string,release=false):Promise<void>{
    if(!/^[a-f0-9-]{36}$/.test(owner))throw new Error('Invalid device lease');
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});const lock=this.file(id)+'.lock';let handle;
    try{handle=await fs.open(lock,'wx',0o600);}catch(error:any){if(error.code==='EEXIST')throw new SyncConflict('Another device is updating this profile');throw error;}
    try{const active=await this.currentLease(id);if(active&&active.owner!==owner)throw new SyncConflict('This profile is open on another device');const target=this.file(id)+'.lease';if(release){await fs.unlink(target).catch((e:any)=>{if(e.code!=='ENOENT')throw e;});}else{const temp=target+'.'+randomBytes(8).toString('hex')+'.tmp';await fs.writeFile(temp,JSON.stringify({owner,expires:Date.now()+90000}),{flag:'wx',mode:0o600});await fs.rename(temp,target);}}
    finally{await handle.close();await fs.unlink(lock);}
  }
  async put(blob: SyncBlob, previous: string | null,owner?:string): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const lock = this.file(blob.id) + '.lock';
    let handle;
    try { handle = await fs.open(lock, 'wx', 0o600); } catch (error: any) { if (error.code === 'EEXIST') throw new SyncConflict('Another sync operation is updating this profile. Try again after it finishes.'); throw error; }
    try {
      const lease=await this.currentLease(blob.id);if(lease&&lease.owner!==owner)throw new SyncConflict('This profile is open on another device');
      const existing = await this.get(blob.id);
      if ((existing?.revision ?? null) !== previous) throw new SyncConflict();
      const temp = this.file(blob.id) + '.' + randomBytes(8).toString('hex') + '.tmp';
      await fs.writeFile(temp, JSON.stringify(blob), { mode: 0o600, flag: 'wx' });
      await fs.rename(temp, this.file(blob.id));
    } finally { await handle.close(); await fs.unlink(lock); }
  }
}
export class ServerProvider implements SyncProvider {
  readonly url: string;
  constructor(url: string, readonly token: string) {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Use a sync URL without credentials, query, or fragment');
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(parsed.hostname))) throw new Error('Cloud sync requires HTTPS; local development may use HTTP on localhost');
    this.url = parsed.href.replace(/\/$/, '');
    if (!token) throw new Error('Enter the sync server access token');
  }
  private async request(route: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetch(this.url + route, { ...init, redirect: 'error', signal: AbortSignal.timeout(45000), headers: { Authorization: 'Bearer ' + this.token, ...init.headers } });
    if (response.status === 409 || response.status === 412) throw new SyncConflict();
    if (response.status === 401 || response.status === 403) throw new Error('The sync server rejected your access token');
    if (!response.ok && response.status !== 404) throw new Error('Sync server request failed (' + response.status + ')');
    if (Number(response.headers.get('content-length') ?? 0) > MAX_SYNC_BYTES) throw new Error('Sync server response is too large');
    return response;
  }
  private async json(response: Response): Promise<any> {
    const reader = response.body?.getReader(); if (!reader) throw new Error('Empty sync server response');
    const chunks: Uint8Array[] = []; let bytes = 0;
    while (true) { const result = await reader.read(); if (result.done) break; bytes += result.value.byteLength; if (bytes > MAX_SYNC_BYTES) { await reader.cancel(); throw new Error('Sync server response is too large'); } chunks.push(result.value); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async list(): Promise<RemoteProfile[]> { const data = await this.json(await this.request('/v1/profiles')); if (!Array.isArray(data.profiles) || data.profiles.length > 10000) throw new Error('Invalid sync inventory'); return data.profiles.map((p: any) => ({ id: checkId(p.id), name: String(p.name).slice(0,150), updatedAt: String(p.updatedAt), revision: String(p.revision), size: Number(p.size) })); }
  async get(id: string): Promise<SyncBlob | null> { const response = await this.request('/v1/profiles/' + checkId(id)); if (response.status === 404) return null; return validateBlob(await this.json(response), id); }
  async put(blob: SyncBlob, previous: string | null,owner?:string): Promise<void> { await this.request('/v1/profiles/' + checkId(blob.id), { method: 'PUT', headers: { 'Content-Type':'application/json', ...(owner?{'X-Orbis-Lease':owner}:{}), ...(previous ? {'If-Match': '"' + previous + '"'} : {'If-None-Match': '*'}) }, body: JSON.stringify(blob) }); }
  async lease(id:string,owner:string,release=false):Promise<void>{const response=await this.request('/v1/profiles/'+checkId(id)+'/lease',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({owner,release})});if(response.status===404)throw new Error('Update the Orbis sync server to support profile leases before opening cloud profiles');}
}
