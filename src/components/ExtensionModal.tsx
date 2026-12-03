import {useState} from 'react';
import {Field,Modal,Toggle,Spinner,type Action} from '../App';
import type {ExtensionRecord,Platform} from '../../shared/types';

export default function ExtensionModal({extension,assignmentOnly=false,act,close}:{extension?:ExtensionRecord;assignmentOnly?:boolean;act:Action;close():void}){
  const [source,setSource]=useState(extension?.storeId?'store':extension?'archive':'folder');
  const [storeUrl,setStoreUrl]=useState(extension?.storeId??''),[all,setAll]=useState(extension?.defaultEnabled??false),[platforms,setPlatforms]=useState<Platform[]>(extension?.platforms??[]);
  const [existing,setExisting]=useState(false),[busy,setBusy]=useState(false),[installed,setInstalled]=useState(assignmentOnly?extension?.id:undefined);
  const submit=async()=>{setBusy(true);try{
    let id=installed;if(!id){const result=await act(extension?'extension.replace':'extension.import',{...(extension?{id:extension.id}:{}),source,...(source==='store'?{storeUrl}:{})},extension?'Extension updated':'Extension imported');if(!result.ok||!result.value)return;id=result.value.id;setInstalled(id);}
    if((await act('extension.update',{id,defaultEnabled:all,platforms,applyExisting:existing},'Extension assignments saved')).ok)close();
  }finally{setBusy(false);}};
  return <Modal title={assignmentOnly?'Assign extension':extension?'Update extension':'Add an extension'} subtitle={extension?.name??'Chrome Web Store, ZIP/CRX archive or unpacked folder.'} close={close}><form onSubmit={e=>{e.preventDefault();void submit();}}><div className="modal-body">
    {!assignmentOnly&&!installed&&<><Field label="Extension source"><select aria-label="Extension source" value={source} onChange={e=>setSource(e.target.value)}><option value="folder">Unpacked folder</option><option value="archive">ZIP or signed CRX3 file</option><option value="store">Chrome Web Store</option></select></Field>{source==='store'?<Field label="Chrome Web Store URL" required><input aria-label="Chrome Web Store URL" value={storeUrl} onChange={e=>setStoreUrl(e.target.value)} placeholder="https://chromewebstore.google.com/detail/..." required/></Field>:<p className="editor-hint">A native file chooser opens when you continue. Manifest V3 is required.</p>}{extension&&<p className="editor-hint">Stop profiles using this extension before updating. The previous files are kept in an extension backup.</p>}</>}
    <Toggle label="Default for all new profiles" checked={all} onChange={setAll}/><Field label="Or automatically add to these profile types"><div className="form-grid">{(['general','facebook','google','tiktok','amazon','crypto','onlyfans'] as Platform[]).map(p=><label className="inline-checkbox" key={p}><input type="checkbox" checked={platforms.includes(p)} onChange={e=>setPlatforms(v=>e.target.checked?[...v,p]:v.filter(x=>x!==p))}/>{p}</label>)}</div></Field><Toggle label="Apply to existing matching profiles" description="Adds this extension to stopped profiles matching the rules above." checked={existing} onChange={setExisting}/>
    </div><div className="modal-footer"><button className="button secondary" type="button" onClick={close}>Cancel</button><button className="button primary" disabled={busy}>{busy&&<Spinner/>}{assignmentOnly?'Save assignments':installed?'Save assignments':extension?'Update extension':'Import extension'}</button></div></form></Modal>;
}
