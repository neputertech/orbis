import type { BrowserContext } from 'playwright-core';
import { gzipSync } from 'node:zlib';
import type { Fingerprint } from '../shared/fingerprint';
import { fingerprintEngineVersion, fingerprintMemory, COUNTRY_LANGUAGES } from '../shared/fingerprint';
import { extendedGpu } from '../shared/extended-gpu-models';
import type { Profile, ProxyCheck } from '../shared/types';

export interface Environment { ip?: string; timezone: string; language: string; latitude?: number; longitude?: number }
export function resolveEnvironment(profile: Profile, check?: ProxyCheck | null): Environment {
  const fp=profile.fingerprint!;
  const timezone=fp.timezoneMode==='manual'?profile.timezone:check?.timezone||Intl.DateTimeFormat().resolvedOptions().timeZone;
  const language=fp.languageMode==='manual'?profile.locale:COUNTRY_LANGUAGES[check?.countryCode||'']||profile.locale||'en-US';
  if(profile.proxyId && (fp.timezoneMode==='auto'&&!check?.timezone || fp.geolocationMode==='auto'&&(check?.latitude===undefined||check?.longitude===undefined)))throw new Error('The proxy check did not return the location required by Auto. Verify the proxy or choose manual timezone and geolocation.');
  return {ip:check?.ip,timezone,language,...(fp.geolocationMode==='manual'?{latitude:fp.latitude,longitude:fp.longitude}:fp.geolocationMode==='auto'?{latitude:check?.latitude,longitude:check?.longitude}:{})};
}
export function nativeArguments(fp: Fingerprint, environment: Environment): string[] {
  const args=[`--fingerprint=${fp.seed}`,`--fingerprint-platform=${fp.os}`,`--fingerprint-platform-version=${fp.osVersion}`,'--fingerprint-brand=Chrome',`--fingerprint-brand-version=${fingerprintEngineVersion(fp)}`,`--fingerprint-hardware-concurrency=${fp.cpu}`,`--timezone=${environment.timezone}`,`--lang=${environment.language}`,`--accept-lang=${[...new Set([environment.language,environment.language.split('-')[0]])].join(',')}`];
  if(fp.engine==='extended'){
    args.push(`--fingerprint-device-memory=${fingerprintMemory(fp)}`);
    if(fp.webglInfo==='manual'){const gpu=extendedGpu(fp.gpuIndex);args.push(`--fingerprint-gpu-vendor=${gpu.webglVendor}`,`--fingerprint-gpu-renderer=${gpu.renderer}`);}else args.push('--disable-gpu-fingerprint');
    if(fp.canvas!=='noise'&&fp.webgl!=='noise')args.push('--disable-fingerprint-noise');
    if(fp.webrtc==='altered'||fp.webrtc==='manual')args.push(`--webrtc-ip=${fp.webrtc==='manual'?fp.webrtcIp:environment.ip}`);
    if(fp.screenMode==='manual'){
      const screen={width:fp.screenWidth,height:fp.screenHeight,avail_width:fp.screenWidth,avail_height:fp.screenHeight-40,color_depth:24,device_pixel_ratio:fp.deviceScaleFactor};
      args.push(`--fingerprint-profile=${gzipSync(JSON.stringify({screen})).toString('base64')}`,`--fingerprint-device-pixel-ratio=${fp.deviceScaleFactor}`,`--fingerprint-avail-width=${fp.screenWidth}`,`--fingerprint-avail-height=${fp.screenHeight-40}`);
    }
  }
  const off:string[]=[];
  if(fp.fonts==='real')off.push('font');if(fp.audio!=='noise')off.push('audio');if(fp.clientRects==='real')off.push('clientrects');if(fp.webglInfo==='real')off.push('gpu');
  // Upstream couples 2D and WebGL pixel noise. Mixed modes use the separately
  // tested realm adapter below, so each selector retains its own behavior.
  if(fp.canvas!=='noise'||fp.webgl!=='noise')off.push('canvas');
  if(off.length&&fp.engine!=='extended')args.push(`--disable-spoofing=${off.join(',')}`);
  if(fp.canvas==='off')args.push('--disable-reading-from-canvas');
  if(fp.webgl==='off')args.push('--disable-webgl');
  if(!fp.webgpu)args.push('--disable-webgpu');
  if(fp.screenMode==='manual')args.push(`--fingerprint-screen-width=${fp.screenWidth}`,`--fingerprint-screen-height=${fp.screenHeight}`,`--fingerprint-screen-avail-width=${fp.screenWidth}`,`--fingerprint-screen-avail-height=${fp.screenHeight-(fp.os==='macos'?25:40)}`,`--fingerprint-device-scale-factor=${fp.deviceScaleFactor}`,`--force-device-scale-factor=${fp.deviceScaleFactor}`,`--window-size=${fp.screenWidth},${fp.screenHeight}`);
  if(environment.latitude!==undefined&&environment.longitude!==undefined)args.push(`--fingerprint-location=${environment.latitude},${environment.longitude}`);
  if(fp.webrtc!=='real')args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  if(fp.videoStream==='synthetic')args.push('--use-fake-device-for-media-stream');
  return [...args,...fp.commandLine];
}
interface RealmConfig { seed:number; canvasNoise:boolean; webglNoise:boolean; canvasOff:boolean; webglOff:boolean; webgpu:boolean; audioOff:boolean; webrtc:string; ip:string; media:string; deviceName:string; videoOff:boolean }
/** Supplemental emulation for independent surface modes and identity aliases.
 * Native seed/UA/GPU/CPU/memory/fonts/geometry/audio remain in the engine.
 * This function must be self-contained: it also runs before worker scripts.
 */
function realmAdapter(c: RealmConfig) {
  const g=globalThis as any;
  const define=(target:any,key:string,value:any)=>{try{Object.defineProperty(target,key,{configurable:true,get:()=>value});}catch{}};
  const wrap=(target:any,key:string,handler:(fn:any,self:any,args:any[])=>any)=>{const fn=target?.[key];if(typeof fn!=='function')return;try{Object.defineProperty(target,key,{configurable:true,writable:true,value:new Proxy(fn,{apply:(original,self,args)=>handler(original,self,args)})});}catch{}};
  const noise=(pixels:any)=>{if(!(pixels instanceof Uint8Array)&&!(pixels instanceof Uint8ClampedArray))return pixels;for(let i=0;i<pixels.length;i+=4){const delta=((Math.imul(i+1,2654435761)^c.seed)>>>0)%3-1;pixels[i]=Math.max(0,Math.min(255,pixels[i]+delta));}return pixels;};
  if(c.canvasOff){
    const blocked=()=>{throw new DOMException('Canvas readback is disabled for this profile.','SecurityError');};
    for(const proto of [g.CanvasRenderingContext2D?.prototype,g.OffscreenCanvasRenderingContext2D?.prototype])wrap(proto,'getImageData',blocked);
    for(const key of ['toDataURL','toBlob'])wrap(g.HTMLCanvasElement?.prototype,key,blocked);
    wrap(g.OffscreenCanvas?.prototype,'convertToBlob',()=>Promise.reject(new DOMException('Canvas readback is disabled for this profile.','SecurityError')));
  }
  if(c.webglOff)for(const proto of [g.HTMLCanvasElement?.prototype,g.OffscreenCanvas?.prototype])wrap(proto,'getContext',(fn,self,args)=>['webgl','webgl2','experimental-webgl'].includes(args[0])?null:Reflect.apply(fn,self,args));
  if(c.canvasNoise){
    for(const proto of [g.CanvasRenderingContext2D?.prototype,g.OffscreenCanvasRenderingContext2D?.prototype])wrap(proto,'getImageData',(fn,self,args)=>{const data:any=Reflect.apply(fn,self,args);noise(data.data);return data;});
    const makeNoisy=(canvas:any)=>{const copy=typeof g.HTMLCanvasElement!=='undefined'&&canvas instanceof g.HTMLCanvasElement?g.document.createElement('canvas'):new g.OffscreenCanvas(canvas.width,canvas.height);copy.width=canvas.width;copy.height=canvas.height;const ctx=copy.getContext('2d');ctx.drawImage(canvas,0,0);const image=ctx.getImageData(0,0,copy.width,copy.height);ctx.putImageData(image,0,0);return copy;};
    for(const method of ['toDataURL','toBlob'])wrap(g.HTMLCanvasElement?.prototype,method,(fn,self,args)=>Reflect.apply(fn,makeNoisy(self),args));
    wrap(g.OffscreenCanvas?.prototype,'convertToBlob',(fn,self,args)=>Reflect.apply(fn,makeNoisy(self),args));
  }
  if(c.webglNoise)for(const proto of [g.WebGLRenderingContext?.prototype,g.WebGL2RenderingContext?.prototype])wrap(proto,'readPixels',(fn,self,args)=>{
    const result=Reflect.apply(fn,self,args);
    const [x,y,width,height,format,type,destination,dstOffset=0]=args;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0)return result;
    // Respect PACK state and destination offsets. A numeric destination is a
    // WebGL2 PIXEL_PACK_BUFFER offset; modify the actual buffer so copying it or
    // reading it through a different view cannot recover the unmodified pixels.
    const channels=format===self.RGBA||format===self.RGBA_INTEGER?4:format===self.RGB||format===self.RGB_INTEGER?3:format===self.RG||format===self.RG_INTEGER?2:format===self.RED||format===self.RED_INTEGER||format===self.ALPHA||format===self.LUMINANCE?1:format===self.LUMINANCE_ALPHA?2:0;
    const component=type===self.UNSIGNED_BYTE||type===self.BYTE?1:type===self.UNSIGNED_SHORT||type===self.SHORT||type===self.HALF_FLOAT?2:type===self.FLOAT||type===self.INT||type===self.UNSIGNED_INT?4:0;
    const packed=type===self.UNSIGNED_SHORT_4_4_4_4||type===self.UNSIGNED_SHORT_5_5_5_1||type===self.UNSIGNED_SHORT_5_6_5?2:type===self.UNSIGNED_INT_2_10_10_10_REV||type===self.UNSIGNED_INT_10F_11F_11F_REV||type===self.UNSIGNED_INT_5_9_9_9_REV?4:0;
    const pixelBytes=packed||channels*component;if(!pixelBytes)return result;
    const is2=typeof self.getBufferSubData==='function';
    const alignment=self.getParameter(self.PACK_ALIGNMENT),rowLength=is2?self.getParameter(self.PACK_ROW_LENGTH)||width:width;
    const skipRows=is2?self.getParameter(self.PACK_SKIP_ROWS):0,skipPixels=is2?self.getParameter(self.PACK_SKIP_PIXELS):0;
    const stride=Math.ceil(rowLength*pixelBytes/alignment)*alignment,start=skipRows*stride+skipPixels*pixelBytes;
    const byteLength=start+(height-1)*stride+width*pixelBytes;
    if(!Number.isSafeInteger(byteLength)||byteLength<0)return result;
    const alter=(bytes:Uint8Array,row:number)=>{for(let col=0;col<width;col++){const i=col*pixelBytes;const delta=((Math.imul((row*width+col)*4+1,2654435761)^c.seed)>>>0)%3-1;bytes[i]=Math.max(0,Math.min(255,bytes[i]+delta));}};
    if(typeof destination==='number'&&is2){
      const buffer=self.getParameter(self.PIXEL_PACK_BUFFER_BINDING);
      if(!buffer||!Number.isSafeInteger(destination)||destination<0||destination+byteLength>self.getBufferParameter(self.PIXEL_PACK_BUFFER,self.BUFFER_SIZE)||self.checkFramebufferStatus(self.READ_FRAMEBUFFER)!==self.FRAMEBUFFER_COMPLETE)return result;
      const row=new Uint8Array(width*pixelBytes);
      for(let y=0;y<height;y++){self.getBufferSubData(self.PIXEL_PACK_BUFFER,destination+start+y*stride,row);alter(row,y);self.bufferSubData(self.PIXEL_PACK_BUFFER,destination+start+y*stride,row);}
    }else if(ArrayBuffer.isView(destination)&&Number.isSafeInteger(dstOffset)&&dstOffset>=0){
      const offset=dstOffset*((destination as any).BYTES_PER_ELEMENT||1);
      if(offset+byteLength>destination.byteLength)return result;
      const bytes=new Uint8Array(destination.buffer,destination.byteOffset+offset,byteLength);
      for(let y=0;y<height;y++)alter(bytes.subarray(start+y*stride,start+y*stride+width*pixelBytes),y);
    }
    return result;
  });
  if(!c.webgpu&&g.navigator)define(Object.getPrototypeOf(g.navigator),'gpu',undefined);
  if(c.audioOff)for(const key of ['AudioContext','webkitAudioContext','OfflineAudioContext','webkitOfflineAudioContext'])if(g[key])define(g,key,undefined);
  if(c.webrtc==='off')for(const key of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceCandidate'])if(g[key])define(g,key,undefined);
  if((c.webrtc==='altered'||c.webrtc==='manual')&&c.ip&&g.RTCPeerConnection){
    const localCandidates=new WeakSet<object>();
    const replace=(value:string)=>value.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-f0-9-]+\.local\b/g,(ip:string)=>ip==='0.0.0.0'||ip==='127.0.0.1'?ip:c.ip);
    const Original=g.RTCPeerConnection;const replacement:any=new Proxy(Original,{construct(target,args,newTarget):any{const pc:any=Reflect.construct(target,args,newTarget===replacement?target:newTarget);pc.addEventListener('icecandidate',(event:any)=>{if(event.candidate)localCandidates.add(event.candidate);},{capture:true});return pc;}});
    Object.defineProperty(g,'RTCPeerConnection',{configurable:true,writable:true,value:replacement});Object.defineProperty(Original.prototype,'constructor',{configurable:true,writable:true,value:replacement});if(g.webkitRTCPeerConnection===Original)Object.defineProperty(g,'webkitRTCPeerConnection',{configurable:true,writable:true,value:replacement});
    const ice=g.RTCIceCandidate?.prototype;
    if(ice){for(const key of ['candidate','address','relatedAddress']){const d=Object.getOwnPropertyDescriptor(ice,key);if(d?.get)Object.defineProperty(ice,key,{...d,get(){const value=d.get!.call(this);return localCandidates.has(this)&&typeof value==='string'?replace(value):value;}});}wrap(ice,'toJSON',(fn,self,args)=>{const data:any=Reflect.apply(fn,self,args);return localCandidates.has(self)?{...data,candidate:replace(data.candidate||'')}:data;});}
    // Remote descriptions and user-created remote candidates retain their real
    // addresses; only values originating from this connection are rewritten.
    for(const key of ['localDescription','currentLocalDescription','pendingLocalDescription']){const descriptor=Object.getOwnPropertyDescriptor(Original.prototype,key);if(descriptor?.get)Object.defineProperty(Original.prototype,key,{...descriptor,get(){const value=descriptor.get!.call(this);return value?new Proxy(value,{get(target:any,key){if(key==='sdp')return replace(target.sdp);if(key==='toJSON')return()=>({...target.toJSON(),sdp:replace(target.sdp)});return Reflect.get(target,key,target);}}):value;}});}
  }
  if(g.navigator?.mediaDevices){
    const media=g.navigator.mediaDevices;
    const hash=(value:string)=>{let n=c.seed;for(let i=0;i<value.length;i++)n=Math.imul(n^value.charCodeAt(i),16777619)>>>0;return n.toString(16).padStart(8,'0').repeat(8);};
    if(c.media==='off')wrap(Object.getPrototypeOf(media),'enumerateDevices',()=>Promise.resolve([]));
    const nativeIds=new Map<string,string>();
    const maskId=(id:string)=>{if(!id)return id;const masked=hash(`device:${id}`);nativeIds.set(masked,id);return masked;};
    const maskGroup=(id:string)=>{if(!id)return id;const masked=hash(`group:${id}`);nativeIds.set(masked,id);return masked;};
    const settings=(value:any)=>({...value,...(value.deviceId?{deviceId:maskId(value.deviceId)}:{}),...(value.groupId?{groupId:maskGroup(value.groupId)}:{})});
    if(c.media==='masked')wrap(Object.getPrototypeOf(media),'enumerateDevices',async(fn,self,args)=>{const list:any=await Reflect.apply(fn,self,args);return list.map((device:any,index:number)=>{
      // Preserve the real permission gate: unnamed devices stay unnamed.
      const values={deviceId:device.deviceId?maskId(device.deviceId):'',groupId:device.groupId?maskGroup(device.groupId):'',kind:device.kind,label:device.label?`${c.deviceName||'Device'} ${device.kind==='videoinput'?'Camera':device.kind==='audioinput'?'Microphone':'Speaker'}`:''};
      return new Proxy(device,{get(target,key){if(key==='toJSON')return()=>({...values});if(key==='getCapabilities'&&typeof target.getCapabilities==='function')return()=>settings(target.getCapabilities());if(key in values)return values[key as keyof typeof values];return Reflect.get(target,key,target);}});
    });});
    if(c.media==='masked'){
      const constraints=(value:any):any=>{if(!value||typeof value!=='object')return value;if(Array.isArray(value))return value.map(constraints);const out={...value};for(const key of Object.keys(out))out[key]=key==='deviceId'||key==='groupId'?typeof out[key]==='string'?nativeIds.get(out[key])||out[key]:out[key]&&typeof out[key]==='object'?Object.fromEntries(Object.entries(out[key]).map(([k,v])=>[k,Array.isArray(v)?v.map(id=>nativeIds.get(id)||id):typeof v==='string'?nativeIds.get(v)||v:v])):out[key]:constraints(out[key]);return out;};
      const nativeSettings=g.MediaStreamTrack?.prototype.getSettings;
      const label=Object.getOwnPropertyDescriptor(g.MediaStreamTrack?.prototype||{},'label');
      if(label?.get&&nativeSettings)Object.defineProperty(g.MediaStreamTrack.prototype,'label',{...label,get(){const value=label.get!.call(this),info:any=Reflect.apply(nativeSettings,this,[]);return value&&info.deviceId?`${c.deviceName||'Device'} ${this.kind==='video'?'Camera':'Microphone'}`:value;}});
      wrap(Object.getPrototypeOf(media),'getUserMedia',(fn,self,args)=>Reflect.apply(fn,self,[constraints(args[0])]));
      for(const key of ['getSettings','getCapabilities'])wrap(g.MediaStreamTrack?.prototype,key,(fn,self,args)=>settings(Reflect.apply(fn,self,args)));
      wrap(g.MediaStreamTrack?.prototype,'applyConstraints',(fn,self,args)=>Reflect.apply(fn,self,[constraints(args[0])]));
      wrap(g.HTMLMediaElement?.prototype,'setSinkId',(fn,self,args)=>Reflect.apply(fn,self,[nativeIds.get(args[0])||args[0]]));
    }
    if(c.media==='off'||c.videoOff)wrap(Object.getPrototypeOf(media),'getUserMedia',()=>Promise.reject(new DOMException('Media capture is disabled for this profile.','NotAllowedError')));
  }
}

/** A small CDP client installs worker adapters at the pause-before-script boundary.
 * It never rewrites downloaded scripts, URLs, CSP or website source code. */
class WorkerAdapter {
  private socket: WebSocket; private id=0; private pending=new Map<number,{resolve(value:any):void;reject(error:Error):void;timer:ReturnType<typeof setTimeout>}>();
  private jobs=new Set<Promise<void>>(); private failure:Error|undefined;private closed=false;
  private installedWorkers=new Set<string>();
  constructor(endpoint:string,private source:string,private onFailure:(error:Error)=>void){this.socket=new WebSocket(endpoint);this.socket.addEventListener('message',event=>{
    const message=JSON.parse(String(event.data));const job=this.pending.get(message.id);
    if(job){this.pending.delete(message.id);clearTimeout(job.timer);if(message.error)job.reject(new Error(message.error.message));else job.resolve(message.result);}
    if(message.method==='Target.attachedToTarget'){
      const {sessionId,targetInfo,waitingForDebugger}=message.params;
      if(process.env.ORBIS_FINGERPRINT_DEBUG)console.info('Fingerprint target',targetInfo.type,waitingForDebugger);
      const task=this.configure(sessionId,targetInfo.type,targetInfo.targetId,waitingForDebugger).catch(error=>{if(this.closed||/Session.*(?:not found|closed)|Target closed|No session with given id|Inspected target navigated or closed/i.test(error.message))return;this.failure=error;this.onFailure(error);if(process.env.ORBIS_FINGERPRINT_DEBUG)console.error('Fingerprint adapter',error.message);}).finally(()=>this.jobs.delete(task));this.jobs.add(task);
    }
  });}
  private send(method:string,params:any={},sessionId?:string):Promise<any>{const id=++this.id;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`Worker adapter timed out: ${method}`));},10000);this.pending.set(id,{resolve,reject,timer});this.socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
  private async configure(sessionId:string,type:string,targetId:string,waiting:boolean){
    try {
      if(['worker','shared_worker','service_worker'].includes(type)){
        // Deduplicate on the controller side. No state or product marker is
        // published into a website's global object or built-in prototypes.
        if(this.installedWorkers.has(targetId))return;
        this.installedWorkers.add(targetId);
        // Shared/service workers create their default context only after resume.
        // Queue the evaluation before opening that gate; awaiting it first deadlocks.
        const evaluation=this.send('Runtime.evaluate',{expression:this.source},sessionId);
        if(waiting){await this.send('Runtime.runIfWaitingForDebugger',{},sessionId);waiting=false;}
        const value=await evaluation;if(value.exceptionDetails)throw new Error(`Worker fingerprint adapter failed: ${value.exceptionDetails.text}`);
      }
      if(['page','iframe'].includes(type))await this.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true},sessionId);
    }finally{if(waiting)await this.send('Runtime.runIfWaitingForDebugger',{},sessionId).catch(()=>{});}
  }
  async ready(){await new Promise<void>((resolve,reject)=>{this.socket.addEventListener('open',()=>resolve(),{once:true});this.socket.addEventListener('error',()=>reject(new Error('Could not connect the worker fingerprint adapter')),{once:true});});await this.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true});while(this.jobs.size)await Promise.all([...this.jobs]);if(this.failure)throw this.failure;}
  close(){this.closed=true;for(const job of this.pending.values()){clearTimeout(job.timer);job.reject(new Error('Browser adapter closed'));}this.pending.clear();this.socket.close();}
}
export async function installRealmAdapter(context:BrowserContext,endpoint:string,profile:Profile,environment:Environment):Promise<()=>void> {
  const fp=profile.fingerprint!;
  const mixed=fp.engine!=='extended'&&fp.canvas!=='off'&&((fp.canvas==='noise')!==(fp.webgl==='noise'));
  const cfg:RealmConfig={seed:fp.seed,canvasNoise:mixed&&fp.canvas==='noise',webglNoise:fp.engine!=='extended'&&(mixed||fp.canvas==='off')&&fp.webgl==='noise',canvasOff:fp.canvas==='off',webglOff:fp.webgl==='off',webgpu:fp.webgpu,audioOff:fp.audio==='off',webrtc:fp.engine==='extended'&&['altered','manual'].includes(fp.webrtc)?'disable_udp':fp.webrtc,ip:fp.webrtc==='manual'?fp.webrtcIp:environment.ip||'',media:fp.mediaDevices,deviceName:fp.deviceName,videoOff:fp.videoStream==='off'};
  const source=`(()=>{const __name=(fn)=>fn;return (${realmAdapter.toString()})(${JSON.stringify(cfg)})})()`;
  await context.addInitScript({content:source});
  const worker=new WorkerAdapter(endpoint,source,()=>{void context.close().catch(()=>{});});try{await worker.ready();}catch(error){worker.close();throw error;}
  return()=>worker.close();
}
