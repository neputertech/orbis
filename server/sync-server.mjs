import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const LIMIT=64*1024*1024,ID=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
export async function createSyncServer({directory,token,port=38474,host='127.0.0.1'}){
  if(typeof token!=='string'||token.length<32)throw new Error('Set ORBIS_SYNC_TOKEN to an access token with at least 32 characters');
  const root=path.resolve(directory);await fs.mkdir(root,{recursive:true,mode:0o700});
  const file=id=>{if(!ID.test(id))throw new Error('Invalid profile identifier');return path.join(root,id+'.orbis.json');};
  const lease=async id=>{try{const target=file(id)+'.lease',stat=await fs.lstat(target);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1000)throw new Error('Invalid lease');const value=JSON.parse(await fs.readFile(target,'utf8'));return value.expires>Date.now()?value:null;}catch(error){if(error.code==='ENOENT')return null;throw error;}};
  async function read(id){try{const target=file(id),stat=await fs.lstat(target);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>LIMIT)throw new Error('Invalid snapshot');return {value:JSON.parse(await fs.readFile(target,'utf8')),size:stat.size};}catch(error){if(error.code==='ENOENT')return null;throw error;}}
  const server=http.createServer(async(req,res)=>{
    const reply=(status,value,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});res.end(JSON.stringify(value));};
    try{
      if(req.headers.origin)return reply(403,{error:'Browser-origin requests are not accepted'});
      const actual=Buffer.from(req.headers.authorization??''),expected=Buffer.from('Bearer '+token);if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return reply(401,{error:'Unauthorized'});
      const pathname=new URL(req.url??'/','http://localhost').pathname;
      if(pathname==='/v1/health'&&req.method==='GET')return reply(200,{status:'ok',format:'orbis-sync',version:1,leases:true});
      if(pathname==='/v1/profiles'&&req.method==='GET'){
        const profiles=[];for(const name of await fs.readdir(root)){if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.orbis\.json$/.test(name))continue;const id=name.slice(0,-11),record=await read(id);if(record)profiles.push({id,name:record.value.name,updatedAt:record.value.updatedAt,revision:record.value.revision,size:record.size});}
        return reply(200,{profiles});
      }
      const match=/^\/v1\/profiles\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,79})(\/lease)?$/.exec(pathname);if(!match)return reply(404,{error:'Not found'});const id=match[1];
      if(match[2]){
        if(req.method!=='POST')return reply(405,{error:'Use POST'});
        const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>1000)return reply(413,{error:'Lease request is too large'});chunks.push(chunk);}
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!/^[a-f0-9-]{36}$/.test(body.owner)||typeof body.release!=='boolean')return reply(400,{error:'Invalid lease'});
        const lockPath=file(id)+'.lock';let lock;try{lock=await fs.open(lockPath,'wx',0o600);}catch(error){if(error.code==='EEXIST')return reply(409,{error:'Profile is being updated'});throw error;}
        try{const active=await lease(id);if(active&&active.owner!==body.owner)return reply(409,{error:'This profile is open on another device'});const target=file(id)+'.lease';if(body.release)await fs.unlink(target).catch(error=>{if(error.code!=='ENOENT')throw error;});else{const temp=target+'.'+randomBytes(8).toString('hex')+'.tmp';await fs.writeFile(temp,JSON.stringify({owner:body.owner,expires:Date.now()+90000}),{flag:'wx',mode:0o600});await fs.rename(temp,target);}return reply(200,{success:true});}
        finally{await lock.close();await fs.unlink(lockPath);}
      }
      if(req.method==='GET'){const record=await read(id);return record?reply(200,record.value,{ETag:'"'+record.value.revision+'"'}):reply(404,{error:'Not found'});}
      if(req.method!=='PUT')return reply(405,{error:'Use GET or PUT'});
      if(Number(req.headers['content-length']??0)>LIMIT)return reply(413,{error:'Snapshot exceeds 64 MB'});
      if(!req.headers['content-type']?.startsWith('application/json'))return reply(415,{error:'Use application/json'});
      const chunks=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>LIMIT)return reply(413,{error:'Snapshot exceeds 64 MB'});chunks.push(Buffer.from(chunk));}
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(body.id!==id||typeof body.name!=='string'||body.name.length>150||typeof body.updatedAt!=='string'||!body.envelope||body.envelope.format!=='orbis-sync'||body.envelope.version!==1||typeof body.envelope.ciphertext!=='string'||body.revision!==createHash('sha256').update(JSON.stringify(body.envelope)).digest('hex'))return reply(400,{error:'Invalid encrypted Orbis snapshot'});
      const lockPath=file(id)+'.lock';let lock;try{lock=await fs.open(lockPath,'wx',0o600);}catch(error){if(error.code==='EEXIST')return reply(409,{error:'Profile is being updated'});throw error;}
      try{
        const active=await lease(id);if(active&&active.owner!==req.headers['x-orbis-lease'])return reply(409,{error:'This profile is open on another device'});
        const existing=await read(id);
        if(existing){if(req.headers['if-match']!=='"'+existing.value.revision+'"')return reply(412,{error:'Revision conflict'});}
        else if(req.headers['if-none-match']!=='*')return reply(412,{error:'Use If-None-Match: * for a new profile'});
        const temp=file(id)+'.'+randomBytes(8).toString('hex')+'.tmp';await fs.writeFile(temp,JSON.stringify(body),{flag:'wx',mode:0o600});await fs.rename(temp,file(id));
        return reply(existing?200:201,{success:true,revision:body.revision},{ETag:'"'+body.revision+'"'});
      }finally{await lock.close();await fs.unlink(lockPath);}
    }catch(error){reply(400,{error:error.message??'Invalid request'});}
  });
  server.requestTimeout=60000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,()=>{server.removeListener('error',reject);resolve();});});
  return {server,port:server.address().port,close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const service=await createSyncServer({directory:process.env.ORBIS_SYNC_DATA??path.join(process.cwd(),'server-data'),token:process.env.ORBIS_SYNC_TOKEN,port:Number(process.env.ORBIS_SYNC_PORT??38474),host:process.env.ORBIS_SYNC_HOST??'127.0.0.1'});
  console.log(`Orbis encrypted sync server listening on ${process.env.ORBIS_SYNC_HOST??'127.0.0.1'}:${service.port}`);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await service.close();process.exit(0);});
}
