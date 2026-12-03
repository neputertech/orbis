/** Parse text only. Imported documents are data; nothing is executed or followed as an instruction. */
export function parseCookieInput(text: string): any[] {
  if(typeof text!=='string'||text.length>2*1024*1024)throw new Error('Cookie input must be smaller than 2 MB');
  if(!text.trim())return [];
  let values: any[];
  if(text.trim().startsWith('[')||text.trim().startsWith('{')) {
    let parsed;try{parsed=JSON.parse(text);}catch{throw new Error('Invalid cookie JSON');}
    values=Array.isArray(parsed)?parsed:parsed.cookies;
    if(!Array.isArray(values))throw new Error('Use a JSON cookie array, a cookies object, or Netscape cookie text');
  } else {
    values=text.split(/\r?\n/).filter(line=>line.trim()&&(!line.startsWith('#')||line.startsWith('#HttpOnly_'))).map((line,index)=>{
      const cells=line.replace(/^#HttpOnly_/,'').split('\t');
      if(cells.length!==7)throw new Error(`Cookie line ${index+1} must have seven tab-separated Netscape fields`);
      return {domain:cells[0],path:cells[2],secure:cells[3].toUpperCase()==='TRUE',expires:Number(cells[4])||-1,name:cells[5],value:cells[6],httpOnly:line.startsWith('#HttpOnly_'),sameSite:'Lax'};
    });
  }
  if(values.length>10000)throw new Error('Import at most 10,000 cookies at once');
  return values.map((c,index)=>{
    if(!c||typeof c!=='object'||typeof c.name!=='string'||!c.name||c.name.length>500||typeof c.value!=='string'||c.value.length>16000||/[\x00-\x1f\x7f;]/.test(c.name)||/[\x00-\x1f\x7f]/.test(c.value))throw new Error(`Invalid cookie at row ${index+1}`);
    const domain=typeof c.domain==='string'?c.domain:'';
    if(!domain||domain.length>253||/[\s/:?#@\x00-\x1f]/.test(domain))throw new Error(`Invalid cookie domain at row ${index+1}`);
    const cookiePath=c.path??'/';if(typeof cookiePath!=='string'||!cookiePath.startsWith('/')||/[\x00-\x1f]/.test(cookiePath))throw new Error(`Invalid cookie path at row ${index+1}`);
    const expires=c.expires??c.expirationDate??-1;
    if(typeof expires!=='number'||!Number.isFinite(expires)||expires< -1)throw new Error(`Invalid cookie expiry at row ${index+1}`);
    const map:Record<string,string>={unspecified:'Lax',no_restriction:'None',lax:'Lax',strict:'Strict',none:'None'};
    const sameSite=map[String(c.sameSite??'Lax').toLowerCase()];if(!sameSite)throw new Error(`Invalid SameSite at row ${index+1}`);
    return {name:c.name,value:c.value,domain,path:cookiePath,expires:expires===0?-1:expires,httpOnly:!!c.httpOnly,secure:!!c.secure||sameSite==='None',sameSite};
  });
}
export interface ImportOptions {
  delimiter?:string; headerRow?:number; hasHeader?:boolean; mapping?:Record<string,number>;
  namePattern?:string; defaults?:Record<string,any>;
}
export const IMPORT_FIELDS:Record<string,string>={name:'Profile name',group:'Folder',status:'Status',tags:'Tags',platform:'Profile type',startupUrls:'Start pages',proxyInput:'Proxy',accountLogin:'Account login',accountPassword:'Account password',emailLogin:'Email login',emailPassword:'Email password',authToken:'Authentication token',notes:'Notes',locale:'Language',timezone:'Time zone',userAgent:'User agent',cookiesText:'Cookies'};
const FIELD_ALIASES:Record<string,string>={name:'name',profilename:'name',group:'group',folder:'group',status:'status',tags:'tags',platform:'platform',type:'platform',startpages:'startupUrls',startupurls:'startupUrls',proxy:'proxyInput',proxyurl:'proxyInput',proxyinput:'proxyInput',login:'accountLogin',authlogin:'accountLogin',accountlogin:'accountLogin',password:'accountPassword',authpassword:'accountPassword',accountpassword:'accountPassword',emaillogin:'emailLogin',email:'emailLogin',emailpassword:'emailPassword',authtoken:'authToken',token:'authToken',notes:'notes',language:'locale',locale:'locale',timezone:'timezone',useragent:'userAgent',cookies:'cookiesText',cookiestext:'cookiesText'};
export function delimitedRows(text:string,selected?:string):string[][] {
  const first=text.replace(/^\uFEFF/,'').split(/\r?\n/)[0]||'';
  const delimiter=selected||['\t',',',';','|',':'].sort((a,b)=>first.split(b).length-first.split(a).length)[0];
  if(!['\t',',',';','|',':',' '].includes(delimiter))throw new Error('Choose a supported delimiter');
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++) {const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else if(quoted||cell==='')quoted=!quoted;else throw new Error('A CSV quote must start a field');}
    else if(!quoted&&(c===delimiter||c==='\n'||c==='\r')){row.push(cell);cell='';if(c!==delimiter){if(c==='\r'&&text[i+1]==='\n')i++;if(row.some(v=>v.trim()))rows.push(row);row=[];}}
    else cell+=c;}
  if(quoted)throw new Error('CSV contains an unclosed quote');row.push(cell);if(row.some(v=>v.trim()))rows.push(row);return rows;
}
export function inspectProfileImport(text:string,options:ImportOptions={}){
  const offset=options.headerRow??0;if(!Number.isInteger(offset)||offset<0||offset>100)throw new Error('Start row must be between 1 and 101');
  const rows=delimitedRows(text.replace(/^\uFEFF/,''),options.delimiter).slice(offset);
  const hasHeader=options.hasHeader!==false;
  if(rows.length<(hasHeader?2:1))throw new Error('Add a header row and at least one profile');
  const headers=hasHeader?rows[0]:rows[0].map((_,i)=>`Column ${i+1}`);
  if(headers.length>100)throw new Error('Import at most 100 columns');
  const mapping:Record<string,number>={};
  if(hasHeader)headers.forEach((h,index)=>{const field=FIELD_ALIASES[h.trim().toLowerCase().replace(/[\s_.-]+/g,'')];if(field&&mapping[field]===undefined)mapping[field]=index;});
  return {headers,rows:hasHeader?rows.slice(1):rows,mapping};
}
export function parseProfileImport(text:string,options:ImportOptions={}):Record<string,any>[] {
  if(typeof text!=='string'||text.length>2*1024*1024)throw new Error('Profile import must be smaller than 2 MB');
  let records: any[];
  if(/^[\s]*[\[{]/.test(text)){
    let parsed;try{parsed=JSON.parse(text);}catch{throw new Error('Invalid profile JSON');}
    if(parsed.format&&parsed.format!=='orbis-profiles')throw new Error('This is not a supported profile configuration export');
    records=Array.isArray(parsed)?parsed:parsed.profiles??parsed.data;
    if(!Array.isArray(records))throw new Error('JSON must contain a profile array');
  } else {
    const table=inspectProfileImport(text,options),mapping=options.mapping??table.mapping;
    for(const [field,index] of Object.entries(mapping))if(!IMPORT_FIELDS[field]||!Number.isInteger(index)||index<0||index>=table.headers.length)throw new Error('Invalid import column mapping');
    if(mapping.name===undefined&&!options.namePattern)throw new Error('CSV needs a name or profile_name column, or a naming pattern');
    records=table.rows.map((cells,i)=>{if(cells.length!==table.headers.length)throw new Error(`CSV row ${i+2} has ${cells.length} fields; expected ${table.headers.length}`);const value:Record<string,any>={};for(const [field,index] of Object.entries(mapping))value[field]=cells[index].trim();return value;});
  }
  if(records.length<1||records.length>500)throw new Error('Import between 1 and 500 profiles');
  return records.map((record,index)=>{
    if(!record||typeof record!=='object'||Array.isArray(record))throw new Error(`Profile ${index+1} must be an object`);
    const out={...options.defaults,...record,name:record.name??record.profileName??record.profile_name,group:record.group??record.folder??options.defaults?.group??''};
    if(options.namePattern){
      if(typeof options.namePattern!=='string'||options.namePattern.length>150)throw new Error('Use a naming pattern with at most 150 characters');
      const macros:Record<string,string>={'COUNT.ID':String(index+1),'AUTH.LOGIN':String(out.accountLogin??''),'EMAIL.LOGIN':String(out.emailLogin??''),'DATE':new Date().toLocaleDateString('en-CA')};
      out.name=options.namePattern.replace(/\{\{([^}]+)\}\}/g,(_,key)=>{if(!(key in macros))throw new Error(`Unknown naming macro: ${key}`);return macros[key];});
    }
    if(typeof out.name!=='string'||!out.name.trim())throw new Error(`Profile ${index+1} needs a name`);
    if(typeof out.tags==='string')out.tags=out.tags.split(/[;|]/).map((s:string)=>s.trim()).filter(Boolean);
    if(typeof out.startupUrls==='string')out.startupUrls=out.startupUrls.split(/[;|\n]/).map((s:string)=>s.trim()).filter(Boolean);
    if(out.platform==='none')out.platform='general';if(out.platform==='fb')out.platform='facebook';
    // Import configuration only. IDs, local paths and sync bindings never cross from a document.
    delete out.id;delete out.proxyId;delete out.extensionIds;delete out.syncEnabled;delete out.hasCredentials;
    return out;
  });
}
