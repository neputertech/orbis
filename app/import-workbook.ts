import path from 'node:path';
import AdmZip from 'adm-zip';

const xmlText=(value:string)=>value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(_,entity:string)=>{
  const named:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};if(named[entity])return named[entity];
  const code=entity[1]?.toLowerCase()==='x'?parseInt(entity.slice(2),16):parseInt(entity.slice(1),10);
  if(!Number.isInteger(code)||code<1||code>0x10ffff)throw new Error('Invalid workbook text');return String.fromCodePoint(code);
});
function attrs(value:string){const out:Record<string,string>={};for(const match of value.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gs))out[match[1]]=xmlText(match[3]);return out;}
const texts=(value:string)=>[...value.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m=>xmlText(m[1])).join('');

/** Read the first XLSX worksheet as data. No formulas, macros, links or XML
 * entities execute. Bounds apply before decompression and before cell parsing. */
export function workbookToCsv(bytes:Buffer):string {
  if(bytes.length>2*1024*1024)throw new Error('Use a workbook smaller than 2 MB');
  const zip=new AdmZip(bytes),entries=zip.getEntries();let size=0;
  if(entries.length>5000)throw new Error('The workbook contains too many files');
  for(const entry of entries){size+=entry.header.size;if(size>16*1024*1024||entry.entryName.includes('..')||entry.entryName.includes('\\')||entry.entryName.startsWith('/'))throw new Error('Unsafe or oversized workbook');}
  const read=(name:string,optional=false)=>{const entry=zip.getEntry(name);if(!entry){if(optional)return '';throw new Error('The workbook is missing a required worksheet part');}const data=entry.getData();if(data.length>16*1024*1024)throw new Error('Oversized workbook XML');const text=data.toString('utf8');if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('Workbook XML entities are unsupported');return text;};
  const book=read('xl/workbook.xml'),relationships=read('xl/_rels/workbook.xml.rels');
  const sheet=/<(?:\w+:)?sheet\s([^>]+)\/?\s*>/.exec(book);if(!sheet)throw new Error('The workbook has no worksheets');
  const relation=[...relationships.matchAll(/<(?:\w+:)?Relationship\s([^>]+)\/?\s*>/g)].map(m=>attrs(m[1])).find(r=>r.Id===attrs(sheet[1])['r:id']);
  if(!relation||relation.TargetMode==='External')throw new Error('External worksheets are unsupported');
  const target=relation.Target.startsWith('/')?relation.Target.slice(1):path.posix.normalize('xl/'+relation.Target);
  if(!target.startsWith('xl/worksheets/'))throw new Error('Invalid worksheet path');
  const shared=[...read('xl/sharedStrings.xml',true).matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(m=>texts(m[1]));
  const rows:string[][]=[];let columns=0;
  for(const row of read(target).matchAll(/<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g)){
    if(rows.length>=601)throw new Error('Import at most 500 profiles and 100 leading rows');
    const cells:string[]=[];
    for(const cell of row[1].matchAll(/<(?:\w+:)?c\s([^>]+)>([\s\S]*?)<\/(?:\w+:)?c>/g)){
      const a=attrs(cell[1]),letter=/^([A-Z]+)/.exec(a.r??'')?.[1];let column=letter?[...letter].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1:cells.length;
      if(column>99)throw new Error('Import at most 100 columns');
      const raw=/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(cell[2])?.[1]??'';
      const value=a.t==='s'?shared[Number(raw)]:a.t==='inlineStr'?texts(cell[2]):xmlText(raw);
      if(value===undefined||value.length>2*1024*1024)throw new Error('Invalid or oversized workbook cell');cells[column]=value;
    }
    if(cells.some(v=>v?.trim())){columns=Math.max(columns,cells.length);rows.push(cells);}
  }
  return rows.map(row=>Array.from({length:columns},(_,i)=>'"'+(row[i]??'').replaceAll('"','""')+'"').join(',')).join('\n');
}
