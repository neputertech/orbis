/** The pinned native engine is Veil Chromium (MIT), not Dolphin's proprietary engine. */
import { GPU_MODELS } from './gpu-models';
import { EXTENDED_GPU_MODELS } from './extended-gpu-models';
export { GPU_MODELS } from './gpu-models';
export const ENGINE_VERSION = '153.0.8010.52';
export const EXTENDED_ENGINE_VERSION = '151.0.7922.108';
export type SurfaceMode = 'real' | 'noise' | 'off';
export interface Fingerprint {
  version: 1; enabled: boolean; seed: number; engine?: 'legacy' | 'extended';
  os: 'windows' | 'macos' | 'linux'; osVersion: string;
  cpu: number; memory: 'auto' | 2 | 4 | 8; architecture: 'x86' | 'arm';
  canvas: SurfaceMode; webgl: SurfaceMode; webglInfo: 'real' | 'manual'; gpuIndex: number;
  webgpu: boolean; clientRects: 'real' | 'noise'; audio: 'real' | 'noise' | 'off'; fonts: 'real' | 'masked';
  webrtc: 'real' | 'off' | 'disable_udp' | 'altered' | 'manual'; webrtcIp: string;
  timezoneMode: 'auto' | 'manual'; languageMode: 'auto' | 'manual';
  geolocationMode: 'auto' | 'manual' | 'real'; latitude: number; longitude: number; accuracy: number;
  geolocationPermission: 'prompt' | 'allow' | 'block';
  screenMode: 'real' | 'manual'; screenWidth: number; screenHeight: number; deviceScaleFactor: number;
  mediaDevices: 'real' | 'masked' | 'off'; deviceName: string; videoStream: 'real' | 'synthetic' | 'off';
  ports: 'real' | 'protect'; protectedPorts: number[]; doNotTrack: boolean;
  hideProfileName: boolean; substituteProfile: boolean; commandLine: string[];
}
export function randomSeed(): number {
  const bytes = new Uint32Array(1); globalThis.crypto.getRandomValues(bytes); return (bytes[0]&0x7fffffff) || 1;
}
export function defaultFingerprint(seed = randomSeed()): Fingerprint {
  return { version: 1, enabled: true, seed, os: 'windows', osVersion: '10.0.0', cpu: [4,8,8,12,16][seed % 5], memory: 'auto', architecture: 'x86',
    canvas: 'noise', webgl: 'noise', webglInfo: 'manual', gpuIndex: seed % GPU_MODELS.length,
    webgpu: false, clientRects: 'noise', audio: 'noise', fonts: 'real', webrtc: 'disable_udp', webrtcIp: '',
    timezoneMode: 'auto', languageMode: 'auto', geolocationMode: 'auto', latitude: 0, longitude: 0, accuracy: 100,
    geolocationPermission: 'prompt', screenMode: 'manual', screenWidth: [1920,1536,1440][seed%3], screenHeight: [1080,864,900][seed%3], deviceScaleFactor: 1,
    mediaDevices: 'masked', deviceName: '', videoStream: 'real', ports: 'protect', protectedPorts: [3389,5900,5800,7070,6568,5938,63333,5901,5902,5903],
    doNotTrack: false, hideProfileName: false, substituteProfile: true, commandLine: [] };
}
export function reportedMemory(seed: number): 2|4|8 { return ([8,8,8,4,8,2] as const)[seed % 6]; }
export function fingerprintMemory(fp:Fingerprint):2|4|8{return fp.engine==='extended'&&fp.memory!=='auto'?fp.memory:reportedMemory(fp.seed);}
export function fingerprintEngineVersion(fp:Fingerprint):string{return fp.engine==='extended'?EXTENDED_ENGINE_VERSION:ENGINE_VERSION;}
export function gpuModels(fp:Fingerprint){return fp.engine==='extended'?EXTENDED_GPU_MODELS:GPU_MODELS;}
export function allowedMemory(gpuIndex: number): Array<2|4|8> {
  return [...new Set(Array.from({length:6},(_,i)=>reportedMemory(gpuIndex+i*GPU_MODELS.length)))];
}
export interface FingerprintRandomization { gpu?:boolean; memory?:boolean; cpu?:boolean; screen?:boolean }
export function freshFingerprint(source: Fingerprint, randomize: FingerprintRandomization={}, used=new Set<number>()): Fingerprint {
  if(source.engine==='extended'){
    for(let i=0;i<1000;i++){const fresh=defaultFingerprint();if(fresh.seed===source.seed||used.has(fresh.seed))continue;used.add(fresh.seed);return validateFingerprint({...source,seed:fresh.seed,...(randomize.gpu?{gpuIndex:fresh.seed%EXTENDED_GPU_MODELS.length}:{}),...(randomize.memory?{memory:'auto'}:{}),...(randomize.cpu?{cpu:fresh.cpu}:{}),...(randomize.screen?{screenWidth:fresh.screenWidth,screenHeight:fresh.screenHeight}:{})});}
    throw new Error('Could not generate a distinct fingerprint');
  }
  const compatible=GPU_MODELS.map((_,i)=>i).filter(i=>randomize.memory||source.memory==='auto'||allowedMemory(i).includes(source.memory));
  for(let attempt=0;attempt<1000;attempt++){
    const fresh=defaultFingerprint();
    const gpuIndex=randomize.gpu?compatible[fresh.seed%compatible.length]:source.gpuIndex;
    const out=validateFingerprint({...source,seed:fresh.seed,gpuIndex,memory:randomize.memory?'auto':source.memory,
      ...(randomize.cpu?{cpu:fresh.cpu}:{}),...(randomize.screen?{screenWidth:fresh.screenWidth,screenHeight:fresh.screenHeight}:{}),
    });
    if(out.seed!==source.seed&&!used.has(out.seed)){used.add(out.seed);return out;}
  }
  throw new Error('Could not generate a distinct fingerprint for these settings.');
}
/** Native memory and GPU are seed-derived. Solve their constraints, never display an unapplied value. */
export function fitSeed(seed: number, gpuIndex: number | null, memory: Fingerprint['memory']): number {
  const limit = 0x7fffffff;
  let candidate = Math.max(1, Math.floor(seed));
  if (gpuIndex !== null) candidate = Math.floor(candidate/GPU_MODELS.length)*GPU_MODELS.length+gpuIndex;
  const step = gpuIndex === null ? 1 : GPU_MODELS.length;
  for (let i=0;i<6;i++,candidate+=step) {
    if(candidate>limit) candidate=gpuIndex===null?1:GPU_MODELS.length+gpuIndex;
    if(candidate>0 && (memory==='auto'||reportedMemory(candidate)===memory)) return candidate;
  }
  throw new Error('This native GPU and memory combination is unavailable. Choose Auto memory or another GPU.');
}
const choices = <T extends string>(value: unknown, allowed: readonly T[], name: string): T => { if(typeof value!=='string'||!allowed.includes(value as T))throw new Error(`Invalid ${name}`);return value as T; };
function number(value: unknown, min: number, max: number, name: string, integer=false): number { if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||(integer&&!Number.isInteger(value)))throw new Error(`Invalid ${name}`);return value; }
const bool = (value: unknown,name:string) => {if(typeof value!=='boolean')throw new Error(`Invalid ${name}`);return value;};
const str = (value: unknown,max:number,name:string) => {if(typeof value!=='string'||value.length>max||/[\x00-\x1f]/.test(value))throw new Error(`Invalid ${name}`);return value.trim();};
export function validateFingerprint(input: unknown): Fingerprint {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Fingerprint must be an object');
  const p=input as Fingerprint;
  if(p.version!==1)throw new Error('Unsupported fingerprint format');
  const seed=number(p.seed,1,0x7fffffff,'fingerprint seed',true);
  const out: Fingerprint = {version:1, enabled:bool(p.enabled,'fingerprint mode'), seed,
    os:choices(p.os,['windows','macos','linux'],'operating system'),osVersion:str(p.osVersion,30,'OS version'),
    cpu:number(p.cpu,1,64,'CPU cores',true),memory:p.memory==='auto'?'auto':number(p.memory,2,8,'device memory',true) as 2|4|8,
    architecture:choices(p.architecture,['x86','arm'],'architecture'),
    canvas:choices(p.canvas,['real','noise','off'],'canvas'),webgl:choices(p.webgl,['real','noise','off'],'WebGL'),
    webglInfo:choices(p.webglInfo,['real','manual'],'WebGL information'),gpuIndex:number(p.gpuIndex,0,(p.engine==='extended'?EXTENDED_GPU_MODELS:GPU_MODELS).length-1,'GPU model',true),
    webgpu:bool(p.webgpu,'WebGPU'),clientRects:choices(p.clientRects,['real','noise'],'client rectangles'),audio:choices(p.audio,['real','noise','off'],'audio'),fonts:choices(p.fonts,['real','masked'],'fonts'),
    webrtc:choices(p.webrtc,['real','off','disable_udp','altered','manual'],'WebRTC'),webrtcIp:str(p.webrtcIp,50,'WebRTC IP'),
    timezoneMode:choices(p.timezoneMode,['auto','manual'],'timezone mode'),languageMode:choices(p.languageMode,['auto','manual'],'language mode'),
    geolocationMode:choices(p.geolocationMode,['auto','manual','real'],'geolocation'),latitude:number(p.latitude,-90,90,'latitude'),longitude:number(p.longitude,-180,180,'longitude'),accuracy:number(p.accuracy,1,100000,'location accuracy'),
    geolocationPermission:choices(p.geolocationPermission,['prompt','allow','block'],'geolocation permission'),
    screenMode:choices(p.screenMode,['real','manual'],'screen'),screenWidth:number(p.screenWidth,800,7680,'screen width',true),screenHeight:number(p.screenHeight,600,4320,'screen height',true),deviceScaleFactor:number(p.deviceScaleFactor,0.5,4,'pixel ratio'),
    mediaDevices:choices(p.mediaDevices,['real','masked','off'],'media devices'),deviceName:str(p.deviceName,80,'device alias'),videoStream:choices(p.videoStream,['real','synthetic','off'],'video stream'),
    ports:choices(p.ports,['real','protect'],'port protection'),protectedPorts:[],doNotTrack:bool(p.doNotTrack,'Do Not Track'),hideProfileName:bool(p.hideProfileName,'profile name visibility'),substituteProfile:bool(p.substituteProfile,'profile branding'),commandLine:[]};
  if(p.engine!==undefined)out.engine=choices(p.engine,['legacy','extended'] as const,'native engine');
  if(out.engine!=='extended')out.fonts='real'; // The legacy embedded mask drops multilingual/emoji glyphs.
  if(!['auto',2,4,8].includes(out.memory))throw new Error('Device Memory API supports 2, 4 or 8 GB in this engine');
  if(out.enabled&&out.architecture!==(out.os==='macos'?'arm':'x86'))throw new Error('The native engine supports ARM64 for macOS identities and x86-64 for Windows/Linux identities');
  if(!/^\d{1,3}(\.\d{1,4}){0,2}$/.test(out.osVersion))throw new Error('Use a numeric OS version, such as 10.0.0');
  if(!Array.isArray(p.protectedPorts)||p.protectedPorts.length>200)throw new Error('Use at most 200 protected ports');
  out.protectedPorts=[...new Set(p.protectedPorts.map(v=>number(v,1,65535,'protected port',true)))];
  if(!Array.isArray(p.commandLine)||p.commandLine.length>30)throw new Error('Use at most 30 command line switches');
  out.commandLine=p.commandLine.map(v=>str(v,500,'command line switch'));
  // These flags must remain controlled by Orbis; no shell is ever involved.
  const reserved=/^--(?:user-data|profile-directory|remote-debug|proxy|load-extension|disable-extensions|fingerprint|timezone|lang|accept-lang|user-agent|webrtc|disable-(?:spoofing|fingerprint|canvas-noise|gpu-fingerprint|gpu-string-spoof)|no-sandbox|disable-(?:web-security|sandbox|setuid-sandbox|webgpu|webgl|reading-from-canvas)|enable-webgpu|force-(?:webrtc|device-scale)|window-size|use-fake-device|ignore-certificate|allow-(?:insecure|file-access)|host-resolver|password-store|use-mock-keychain|test-type|enable-automation)/;
  const processOverrides=/^--(?:(?:renderer|utility)-cmd-prefix|gpu-launcher|browser-subprocess-path|(?:renderer|gpu|utility)-startup-dialog|no-zygote|single-process|in-process-gpu|enable-unsafe-webgpu)/;
  for(const flag of out.commandLine)if(!/^--[a-z][a-z0-9-]*(?:=[^\r\n]*)?$/.test(flag)||reserved.test(flag)||processOverrides.test(flag))throw new Error('A custom switch conflicts with Orbis-managed browser settings or security');
  if(out.webrtc==='manual'&&!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(out.webrtcIp))throw new Error('Enter a valid IPv4 address for manual WebRTC');
  if(out.webrtc==='manual'&&out.webrtcIp.split('.').some(n=>+n>255))throw new Error('Enter a valid IPv4 address for manual WebRTC');
  if(out.engine==='extended'){
    if(out.os!=='windows')throw new Error('The extended native engine is validated for Windows identities only');
    if(out.screenMode!=='manual')throw new Error('Choose a manual screen preset for the extended native engine');
    if(out.fonts!=='masked')throw new Error('The extended native engine uses a native platform font mask');
    if(out.audio==='noise'||out.clientRects!=='real')throw new Error('The extended native engine supports natural audio samples and real geometry; audio can also be blocked');
    const modes=[out.canvas,out.webgl].filter(v=>v!=='off');
    if(modes.includes('noise')&&modes.includes('real'))throw new Error('Extended native rendering uses Noise or Real together for canvas and WebGL');
    if(out.webglInfo==='real'&&out.webgl==='noise')throw new Error('Choose Real WebGL rendering when using the real GPU in the extended engine');
  }else{
    out.seed=fitSeed(seed,out.webglInfo==='manual'?out.gpuIndex:null,out.memory);
    out.gpuIndex=out.seed%GPU_MODELS.length;
  }
  return out;
}
export const COUNTRY_LANGUAGES: Record<string,string> = {NP:'ne-NP',US:'en-US',GB:'en-GB',AU:'en-AU',CA:'en-CA',IN:'en-IN',JP:'ja-JP',DE:'de-DE',FR:'fr-FR',ES:'es-ES',BR:'pt-BR',PT:'pt-PT',IT:'it-IT',NL:'nl-NL',KR:'ko-KR',CN:'zh-CN',TW:'zh-TW',HK:'zh-HK',RU:'ru-RU',UA:'uk-UA',PL:'pl-PL',ID:'id-ID',MY:'ms-MY',VN:'vi-VN',TH:'th-TH',TR:'tr-TR',MX:'es-MX',AR:'es-AR',PH:'en-PH',SG:'en-SG',ZA:'en-ZA',NZ:'en-NZ',CH:'de-CH',SE:'sv-SE',NO:'nb-NO',DK:'da-DK',FI:'fi-FI',IL:'he-IL',SA:'ar-SA',AE:'ar-AE',BD:'bn-BD',PK:'ur-PK'};
export function userAgentFor(p: Fingerprint): string {const os=p.os==='windows'?'Windows NT 10.0; Win64; x64':p.os==='macos'?'Macintosh; Intel Mac OS X 10_15_7':'X11; Linux x86_64';return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${fingerprintEngineVersion(p).split('.')[0]}.0.0.0 Safari/537.36`;}
