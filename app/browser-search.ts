import type {BrowserContext} from 'playwright-core';
/** Commit protected search preferences through Chromium's own settings API. */
export async function configureDefaultSearch(context:BrowserContext){
  const page=await context.newPage();
  try{
    await page.goto('chrome://settings/search');
    for(let i=0;i<400;i++){
      const result=await page.evaluate(`(async()=>{
        const roots=[document];let settings;
        while(roots.length){for(const element of roots.pop().querySelectorAll('*')){if(element.localName==='settings-search-page')settings=element;if(element.shadowRoot)roots.push(element.shadowRoot);}}
        const proxy=settings?.browserProxy_;if(!proxy)return null;
        const list=await proxy.getSearchEnginesList();const entries=[...list.defaults,...list.actives,...list.others];const current=entries.find(e=>e.default);
        if(!current)return null;
        if(current.name!=='No Search'&&current.displayName!=='No Search')return {changed:false,name:current.name};
        const engine=entries.find(e=>e.name==='DuckDuckGo'&&e.canBeDefault);
        if(!engine||!Number.isSafeInteger(engine.id))throw Error('A bundled search provider is unavailable');
        // This is chrome://settings/search (location 1). The optional 151
        // engine rejects the Manage Search Engines location (2).
        proxy.setDefaultSearchEngine(engine.id,1,null);
        for(let attempt=0;attempt<40;attempt++){const next=await proxy.getSearchEnginesList();const selected=[...next.defaults,...next.actives,...next.others].find(e=>e.default);if(selected?.id===engine.id)return {changed:true,name:selected.name};await new Promise(resolve=>setTimeout(resolve,50));}
        throw Error('Address-bar search selection was not saved');
      })()`);
      if(result)return result;await new Promise(r=>setTimeout(r,50));
    }
    throw new Error('Browser search settings did not become ready');
  }finally{await page.close();}
}
