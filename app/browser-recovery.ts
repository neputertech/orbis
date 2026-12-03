import {spawn} from 'node:child_process';
import parentProcess from 'node:process';
import {chromium,type Browser} from 'playwright-core';
import {hiddenStorage} from './browser-storage';

/** Restore the cookie jar without restoring browser tabs. In particular, cached
 * site pages and their scripts must not run while recovering a closed profile. */
export async function recoverWithoutTabs(executable:string,directory:string,port:number,origins:Iterable<string>){
  const child=spawn(executable,[`--user-data-dir=${directory}`,`--remote-debugging-port=${port}`,'--remote-debugging-address=127.0.0.1','--headless=new','--no-startup-window','--restore-last-session','--no-first-run','--no-default-browser-check','--disable-extensions','--disable-background-networking','--disable-component-update','--disable-sync','--disable-quic','--disable-session-crashed-bubble','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=<-loopback>'],{windowsHide:true,stdio:'ignore'});
  const terminate=()=>{if(child.exitCode===null)child.kill();};parentProcess.once('exit',terminate);
  let spawnError:Error|undefined;child.once('error',error=>{spawnError=error;});
  let browser:Browser|undefined;
  try{
    let ready=false;
    for(let attempt=0;attempt<100;attempt++){
      if(spawnError)throw spawnError;if(child.exitCode!==null)throw new Error('The recovery browser exited before connecting');
      try{const response=await fetch(`http://127.0.0.1:${port}/json/version`,{signal:AbortSignal.timeout(500)});if(response.ok){ready=true;break;}}catch{}
      await new Promise(r=>setTimeout(r,50));
    }
    if(!ready)throw new Error('The recovery browser did not become ready');
    browser=await chromium.connectOverCDP(`http://127.0.0.1:${port}`,{noDefaults:true,timeout:10000});
    const context=browser.contexts()[0];
    if(!context||context.pages().length)throw new Error('Recovery unexpectedly restored a browser tab');
    // Chromium requires a registered frame target before creating a hidden
    // target. A fresh blank page satisfies that without restoring any sites.
    const blank=await context.newPage();
    const state=await hiddenStorage(context,origins);
    if(context.pages().length!==1||blank.url()!=='about:blank')throw new Error('Recovery unexpectedly opened a website');
    return state;
  }finally{
    if(browser){try{const session=await browser.newBrowserCDPSession();await session.send('Browser.close');}catch{}await browser.close().catch(()=>{});}
    if(child.exitCode===null&&!spawnError){await new Promise<void>(resolve=>{const timer=setTimeout(()=>{if(child.exitCode===null)child.kill();resolve();},5000);child.once('exit',()=>{clearTimeout(timer);resolve();});});}
    parentProcess.off('exit',terminate);
  }
}
