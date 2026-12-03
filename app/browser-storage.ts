import type { BrowserContext } from 'playwright-core';
import type { PortableState } from '../shared/types';
import { storageScript } from './storage-script';

/** Hidden Chromium targets share the profile's storage without creating a tab,
 * activating a window, running site code, or adding a visit to browser history. */
export async function hiddenStorage(context: BrowserContext, origins: Iterable<string>, restore?: PortableState['origins'], merge=false): Promise<PortableState> {
  const originList=[...new Set(origins)];
  if(!originList.length)return {cookies:await context.cookies(),origins:[]};
  const parent=await context.browser()!.newBrowserCDPSession();
  let targetId='',sessionId='',sequence=0;
  const pending=new Map<number,{resolve(v:any):void;reject(e:Error):void;timer:ReturnType<typeof setTimeout>}>();
  const send=(method:string,params:any={}):Promise<any>=>new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(new Error(`Storage operation timed out: ${method}`));},12000);
    pending.set(id,{resolve,reject,timer});
    void parent.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})}).catch(error=>{clearTimeout(timer);pending.delete(id);reject(error);});
  });
  parent.on('Target.receivedMessageFromTarget',event=>{
    if(event.sessionId!==sessionId)return;
    const value=JSON.parse(event.message),job=pending.get(value.id);
    if(job){clearTimeout(job.timer);pending.delete(value.id);if(value.error)job.reject(new Error(value.error.message));else job.resolve(value.result);}
    if(value.method==='Fetch.requestPaused')void send('Fetch.fulfillRequest',{requestId:value.params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html; charset=utf-8'},{name:'Cache-Control',value:'no-store'}],body:Buffer.from('<!doctype html><html></html>').toString('base64')}).catch(()=>{});
  });
  const evaluate=async(expression:string)=>{
    const value=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(value.exceptionDetails)throw new Error('Could not read or restore browser storage');
    return value.result.value;
  };
  try{
    ({targetId}=await parent.send('Target.createTarget',{url:'about:blank',hidden:true}));
    ({sessionId}=await parent.send('Target.attachToTarget',{targetId,flatten:false}));
    await send('Page.enable');await send('Network.enable');
    await send('Network.setBypassServiceWorker',{bypass:true});
    await send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
    const result:PortableState={cookies:await context.cookies(),origins:[]};
    for(const origin of originList){
      const parsed=new URL(origin);if(!['http:','https:'].includes(parsed.protocol)||parsed.origin!==origin)throw new Error('Invalid storage origin');
      const navigation=await send('Page.navigate',{url:origin+'/'});if(navigation.errorText)throw new Error('Could not open the local storage snapshot');
      let ready=false;
      for(let i=0;i<100;i++){
        try{ready=await evaluate(`location.origin === ${JSON.stringify(origin)} && document.readyState !== 'loading'`);}catch{}
        if(ready)break;await new Promise(r=>setTimeout(r,20));
      }
      if(!ready)throw new Error('Browser storage did not become ready');
      const input=restore?.find(item=>item.origin===origin);
      if(input)await evaluate(`(()=>{const module={};${storageScript};const script=new (module.exports.StorageScript())('chromium');const data=${JSON.stringify(input)};if(${merge}){const values=new Map(Object.entries(localStorage));for(const item of data.localStorage)values.set(item.name,item.value);data.localStorage=[...values].map(([name,value])=>({name,value}));}return script.restore(data);})()`);
      const state=await evaluate(`(()=>{const module={};${storageScript};const script=new (module.exports.StorageScript())('chromium');return script.collect({indexedDB:true,opfs:false});})()`);
      if(state.localStorage.length||state.indexedDB?.length)result.origins.push({origin,...state});
    }
    return result;
  }finally{
    for(const job of pending.values()){clearTimeout(job.timer);job.reject(new Error('Storage target closed'));}pending.clear();
    if(targetId)await parent.send('Target.closeTarget',{targetId}).catch(()=>{});
    await parent.detach().catch(()=>{});
  }
}
