import test from 'node:test'; import assert from 'node:assert/strict';
import { askReportCsv } from './ask-export.js';
test('CSV includes scope, table values and protects spreadsheet formulas',()=>{
 const csv=askReportCsv({title:'Example',scope:{companyName:'QA',locations:[{name:'Shop'}],period:{from:'2026-01-01',to:'2026-01-31'},timezone:'UTC'},metrics:[],tables:[{title:'Rows',columns:[{id:'name',label:'Part'},{id:'value',label:'Value'}],rows:[{name:'=1+1',value:'1.25'}]}],notices:['Partial'],sources:[{label:'Receipts'}]});
 assert.match(csv,/2026-01-01/); assert.match(csv,/'=1\+1/); assert.match(csv,/1\.25/); assert.match(csv,/Partial/);
});
test('PDF escapes report content, validates bytes and removes temporary files',async()=>{
 const {mkdtemp,readdir,readFile,writeFile,rm}=await import('node:fs/promises'); const {tmpdir}=await import('node:os'); const {join}=await import('node:path');
 const {askReportPdf}=await import('./ask-export.js'); const root=await mkdtemp(join(tmpdir(),'ask-export-test-'));
 try { const bytes=await askReportPdf({title:'<script>',scope:{},metrics:[],charts:[],tables:[],notices:[],sources:[]},{tempDir:root,renderHtmlToPdf:async(html,pdf)=>{const markup=await readFile(html,'utf8'); assert.match(markup,/&lt;script&gt;/); assert.match(markup,/<header>/); assert.match(markup,/class="notes"/); assert.match(markup,/break-inside:avoid/); await writeFile(pdf,'%PDF-1.7\n');}}); assert.equal(bytes.subarray(0,5).toString(),'%PDF-'); assert.deepEqual(await readdir(root),[]); } finally {await rm(root,{recursive:true,force:true});}
});
test('PDF export recreates its ephemeral parent directory for every request',async()=>{
 const {mkdtemp,readdir,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {askReportPdf}=await import('./ask-export.js');const root=await mkdtemp(join(tmpdir(),'ask-export-missing-'));const ephemeral=join(root,'removed','temp');
 const options={tempDir:ephemeral,renderHtmlToPdf:async(_html,pdf)=>writeFile(pdf,'%PDF-1.7\n')};
 try {for(let attempt=0;attempt<2;attempt++){const bytes=await askReportPdf({title:'QA report'},options);assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert.deepEqual(await readdir(ephemeral),[]);await rm(join(root,'removed'),{recursive:true,force:true});}}finally{await rm(root,{recursive:true,force:true});}
});

test('PDF failures return the safe unavailable contract and clean private workspaces',async()=>{
 const {mkdtemp,readdir,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {askReportPdf}=await import('./ask-export.js');const root=await mkdtemp(join(tmpdir(),'ask-export-failures-'));
 try {
  for(const renderHtmlToPdf of [async()=>{},async()=>{throw new Error('Chrome failed at /private/customer/report.pdf');},async(_,pdf)=>writeFile(pdf,'not pdf')]) {
   await assert.rejects(askReportPdf({title:'QA report'},{tempDir:root,renderHtmlToPdf}),error=>error.statusCode===503 && error.code==='ASK_EXPORT_UNAVAILABLE' && error.message==='PDF export is unavailable.');
   assert.deepEqual(await readdir(root),[]);
  }
 }finally{await rm(root,{recursive:true,force:true});}
});
