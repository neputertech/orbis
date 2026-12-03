import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { OrbisService } from '../shared/types';

const MAX_BODY = 42 * 1024 * 1024;
export async function createApiServer(service: OrbisService, options: { port: number; onListening?: (port:number)=>void }): Promise<{port:number;close():Promise<void>}> {
  let minute=Date.now(),requests=0;
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    const send=(status:number,value:any)=>{res.writeHead(status);res.end(JSON.stringify(value));};
    try{
      if(req.headers.origin) return send(403,{success:false,error:{code:'BROWSER_ORIGIN',message:'The local API does not accept browser-origin requests'}});
      const host=req.headers.host??'';if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))return send(403,{success:false,error:{code:'INVALID_HOST',message:'Use the loopback API address'}});
      const expected=Buffer.from('Bearer '+service.getApiToken()),actual=Buffer.from(req.headers.authorization??'');
      if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return send(401,{success:false,error:{code:'UNAUTHORIZED',message:'A valid Bearer token is required'}});
      if(Date.now()-minute>=60000){minute=Date.now();requests=0;}if(++requests>1500)return send(429,{success:false,error:{code:'RATE_LIMIT',message:'Limit: 1500 requests per minute'}});
      const url=new URL(req.url??'/','http://127.0.0.1');const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);const method=req.method??'GET';
      let payload:any={};
      if(['POST','PUT','PATCH','DELETE'].includes(method)){
        if(Number(req.headers['content-length']??0)>MAX_BODY)return send(413,{success:false,error:{code:'TOO_LARGE',message:'Request exceeds 42 MB'}});
        const chunks:Buffer[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)return send(413,{success:false,error:{code:'TOO_LARGE',message:'Request exceeds 42 MB'}});chunks.push(Buffer.from(chunk));}
        if(size){if(!req.headers['content-type']?.toLowerCase().startsWith('application/json'))return send(415,{success:false,error:{code:'CONTENT_TYPE',message:'Use application/json'}});payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('JSON body must be an object');}
      }
      if(parts[0]!=='v1')return send(404,{success:false,error:{code:'NOT_FOUND',message:'Unknown API route'}});
      let result:any;let status=200;
      if(parts.length===2&&parts[1]==='health'&&method==='GET')result={status:'ok',version:service.snapshot().app.version};
      else if(parts.length===2&&parts[1]==='workspace'&&method==='GET')result=service.snapshot();
      else if(parts.length===3&&parts[1]==='profiles'&&parts[2]==='import'&&method==='POST')result=await service.dispatch('profile.import',payload);
      else if(parts.length===3&&parts[1]==='profiles'&&parts[2]==='quick'&&method==='POST'){result=await service.dispatch('profile.quick',payload);status=201;}
      else if(['folders','statuses','homepages','bookmarks'].includes(parts[1])&&parts.length<=3){
        const kind=({folders:'folder',statuses:'status',homepages:'homepage',bookmarks:'bookmark'} as Record<string,string>)[parts[1]],key=({folders:'folders',statuses:'statuses',homepages:'homepages',bookmarks:'globalBookmarks'} as Record<string,string>)[parts[1]];
        if(parts.length===2&&method==='GET')result=(service.snapshot() as any)[key]??[];
        else if(parts.length===2&&method==='POST'){const {id,...input}=payload;result=await service.dispatch(kind+'.save',input);status=201;}
        else if(parts.length===3&&method==='PATCH')result=await service.dispatch(kind+'.save',{...payload,id:parts[2]});
        else if(parts.length===3&&method==='DELETE')result=await service.dispatch(kind+'.remove',kind==='folder'?{id:parts[2],withProfiles:url.searchParams.get('withProfiles')==='1'}:{ids:[parts[2]]});
        else return send(404,{success:false,error:{code:'NOT_FOUND',message:'Unknown API route'}});
      }
      else if(parts.length===3&&parts[1]==='profiles'&&parts[2]==='batch'&&method==='POST')result=await service.dispatch('profile.mass',payload);
      else if(parts.length===3&&parts[1]==='profiles'&&parts[2]==='bulk'&&method==='PATCH')result=await service.dispatch('profile.bulk',payload);
      else if(parts.length===2&&parts[1]==='templates'&&method==='GET')result=service.snapshot().templates??[];
      else if(parts.length===2&&parts[1]==='templates'&&method==='POST')result=await service.dispatch('template.save',payload);
      else if(parts.length===3&&parts[1]==='templates'&&method==='DELETE')result=await service.dispatch('template.remove',{id:parts[2]});
      else if(parts.length===2&&parts[1]==='profiles'){
        if(method==='GET')result=service.snapshot().profiles.filter(p=>url.searchParams.get('trash')==='1'?!!p.deletedAt:!p.deletedAt);
        else if(method==='POST'){const {id,...input}=payload;result=await service.dispatch('profile.save',input);status=201;}
        else return send(405,{success:false,error:{code:'METHOD',message:'Use GET or POST'}});
      }else if(parts[1]==='profiles'&&parts[2]&&parts.length<=4){
        const id=parts[2],action=parts[3];
        if(!action&&method==='GET'){result=service.snapshot().profiles.find(p=>p.id===id&&!p.deletedAt);if(!result)return send(404,{success:false,error:{code:'NOT_FOUND',message:'Profile not found'}});}
        else if(!action&&method==='PATCH')result=await service.dispatch('profile.save',{...payload,id});
        else if(!action&&method==='DELETE')result=url.searchParams.get('permanent')==='1'?await service.dispatch('profile.purge',{ids:[id],force:true,profilePassword:payload.profilePassword}):await service.dispatch('profile.trash',{ids:[id],profilePassword:payload.profilePassword});
        else if(action==='start'&&method==='POST')result=await service.dispatch('profile.start',{id,headless:payload.headless===true,noTabs:payload.noTabs===true,profilePassword:payload.profilePassword});
        else if(action==='history'&&method==='GET')result=await service.dispatch('profile.history',{id});
        else if(action==='pin'&&method==='POST')result=await service.dispatch('profile.pin',{ids:[id],pinned:payload.pinned!==false});
        else if(action==='unlock'&&method==='POST')result=await service.dispatch('profile.unlock',{id,password:payload.password});
        else if(action==='folder'&&method==='POST')result=payload.folderId?await service.dispatch('folder.attach',{id:payload.folderId,profileIds:[id]}):await service.dispatch('folder.detach',{profileIds:[id]});
        else if(action==='stop'&&method==='POST')result=await service.dispatch('profile.stop',{id});
        else if(action==='duplicate'&&method==='POST')result=await service.dispatch('profile.duplicate',{...payload,id});
        else if(action==='restore'&&method==='POST')result=await service.dispatch('profile.restore',{ids:[id]});
        else if(action==='credentials'&&method==='GET')result=await service.dispatch('profile.credentials',{id});
        else if(action==='cookies'&&method==='GET')result=await service.dispatch('profile.cookies.export',{id});
        else if(action==='cookies'&&method==='POST')result=await service.dispatch('profile.cookies.import',{id,text:payload.text});
        else if(action==='storage'&&method==='GET')result=await service.dispatch('profile.storage.export',{id});
        else if(action==='storage'&&method==='POST')result=await service.dispatch('profile.storage.import',{id,text:payload.text});
        else return send(404,{success:false,error:{code:'NOT_FOUND',message:'Unknown profile action'}});
      }else if(parts.length===3&&parts[1]==='proxies'&&parts[2]==='preview'&&method==='POST')result=await service.dispatch('proxy.preview',payload);
      else if(parts.length===2&&parts[1]==='proxies'){
        if(method==='GET')result=service.snapshot().proxies;
        else if(method==='POST'){const {id,...input}=payload;result=await service.dispatch('proxy.save',input);status=201;}
        else return send(405,{success:false,error:{code:'METHOD',message:'Use GET or POST'}});
      }else if(parts[1]==='proxies'&&parts[2]&&parts.length<=4){
        const id=parts[2];
        if(parts.length===3&&method==='PATCH')result=await service.dispatch('proxy.save',{...payload,id});
        else if(parts.length===3&&method==='DELETE')result=await service.dispatch('proxy.remove',{id});
        else if(parts[3]==='check'&&method==='POST')result=await service.dispatch('proxy.check',{id});
        else if(parts[3]==='rotate'&&method==='POST')result=await service.dispatch('proxy.rotate',{id});
        else return send(404,{success:false,error:{code:'NOT_FOUND',message:'Unknown proxy action'}});
      }else if(parts.length===2&&parts[1]==='extensions'&&method==='GET')result=service.snapshot().extensions;
      else if(parts.length===2&&parts[1]==='runtime'&&method==='GET')result=service.snapshot().runtime;
      else if(parts[1]==='sync'){
        if(parts.length===2&&method==='GET')result=await service.dispatch('sync.list');
        else if(parts.length===3&&parts[2]==='all'&&method==='POST')result=await service.dispatch('sync.all');
        else if(parts.length===4&&['push','pull'].includes(parts[3])&&method==='POST')result=await service.dispatch('sync.'+parts[3],{id:parts[2],preserveLocal:payload.preserveLocal===true});
        else return send(404,{success:false,error:{code:'NOT_FOUND',message:'Unknown sync action'}});
      }else return send(404,{success:false,error:{code:'NOT_FOUND',message:'Unknown API route'}});
      send(status,{success:true,data:result??null});
    }catch(error:any){const message=error?.message??'Request failed';const conflict=error?.code==='CONFLICT'||/Stop this profile|already using|unsynced changes|before editing/.test(message);send(conflict?409:/not found/i.test(message)?404:400,{success:false,error:{code:conflict?'CONFLICT':'INVALID_REQUEST',message}});}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;server.maxRequestsPerSocket=100;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
  const address=server.address();if(!address||typeof address==='string')throw new Error('Could not determine the API port');options.onListening?.(address.port);
  return {port:address.port,close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
