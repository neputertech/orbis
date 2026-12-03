import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import {parseProfileImport} from '../shared/profile-import';
import {workbookToCsv} from '../app/import-workbook';

function workbook(sheet:string,shared=''){
  const zip=new AdmZip();
  zip.addFile('xl/workbook.xml',Buffer.from('<workbook><sheets><sheet name="Accounts" sheetId="1" r:id="rId1"/></sheets></workbook>'));
  zip.addFile('xl/_rels/workbook.xml.rels',Buffer.from('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'));
  zip.addFile('xl/worksheets/sheet1.xml',Buffer.from(sheet));
  if(shared)zip.addFile('xl/sharedStrings.xml',Buffer.from(shared));return zip.toBuffer();
}
test('smart import maps arbitrary columns and delimiters, generates names, and retains separate email and token fields',()=>{
  const text='ignored row\nmail;account;secret;token\nmail@example.com;alice;test-password;token-value';
  const records=parseProfileImport(text,{headerRow:1,delimiter:';',mapping:{emailLogin:0,accountLogin:1,accountPassword:2,authToken:3},namePattern:'{{COUNT.ID}} {{AUTH.LOGIN}} {{EMAIL.LOGIN}}',defaults:{status:'Review',group:'Imports',tags:'one;two'}});
  assert.equal(records[0].name,'1 alice mail@example.com');assert.equal(records[0].accountPassword,'test-password');assert.equal(records[0].authToken,'token-value');assert.equal(records[0].status,'Review');assert.deepEqual(records[0].tags,['one','two']);
  const noHeader=parseProfileImport('alice|secret',{hasHeader:false,mapping:{accountLogin:0,accountPassword:1},namePattern:'{{AUTH.LOGIN}}'});assert.equal(noHeader[0].name,'alice');
  assert.throws(()=>parseProfileImport('A,B\na,b',{mapping:{name:5}}),/mapping/);
  assert.throws(()=>parseProfileImport('A,B\na,b',{mapping:{name:0},namePattern:'{{UNKNOWN}}'}),/Unknown naming macro/);
});
test('XLSX import reads the first worksheet, shared and inline strings, escaped text and cached values without executing formulas',()=>{
  const bytes=workbook('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>login</t></is></c><c r="C1" t="inlineStr"><is><t>notes</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="inlineStr"><is><t>alice</t></is></c><c r="C2" t="str"><f>UNTRUSTED()</f><v>&lt;script&gt;data&lt;/script&gt;</v></c></row></sheetData></worksheet>','<sst><si><t>name</t></si><si><r><t>Research, </t></r><r><t>one</t></r></si></sst>');
  const records=parseProfileImport(workbookToCsv(bytes));assert.equal(records[0].name,'Research, one');assert.equal(records[0].accountLogin,'alice');assert.equal(records[0].notes,'<script>data</script>');
  assert.throws(()=>workbookToCsv(workbook('<!DOCTYPE x [<!ENTITY x SYSTEM "file:///secret">]><worksheet/>')),/entities/);
});
