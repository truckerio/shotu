import assert from 'node:assert/strict';
import test,{before,after} from 'node:test';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {chromium} from 'playwright';

const {outputFiles}=buildSync({stdin:{contents:`
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{CustomerDocumentRenderer}from'./CustomerDocumentRenderer.jsx';import'./workorder-customer-documents.css';import'../admin/commercial/commercial-profile.css';
function App(){const[width,setWidth]=useState(1000),[long,setLong]=useState(false),[type,setType]=useState('estimate');
const projection={type,number:type==='invoice'?'INV-QA-000002':'EST-QA-000002',revision:1,status:'issued',shop:{name:'QA Live Full Flow Shop'},customer:{name:'QA Fleet'},unit:{name:'TRUCK-2'},concern:'Replace worn brake hoses',terms:'No payment requested.',subtotal:'480',tax:'7',total:'487',lines:Array.from({length:long?70:3},(_,i)=>({id:String(i),description:'Brake repair item '+i,quantity:'2',unit:'ea',unitPrice:'40',total:'80'}))};
return <><nav>{[1000,450,320].map(n=><button key={n} onClick={()=>setWidth(n)}>Pane {n}</button>)}<button onClick={()=>setLong(x=>!x)}>Long document</button><button onClick={()=>setType('invoice')}>Invoice</button></nav><div className='workorder-customer-documents' style={{width,maxWidth:'100%'}}><CustomerDocumentRenderer projection={projection}/></div></>}
createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/preview.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'});
let server,browser,base;
before(async()=>{server=createServer((req,res)=>{const f=outputFiles.find(x=>req.url==='/'+x.path.split('/').at(-1));res.setHeader('content-type',f?(req.url.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(f?.contents||'<style>body{margin:0;font:14px Arial}nav{height:40px}</style><link rel="stylesheet" href="/preview.css"><div id="root"></div><script type="module" src="/preview.js"></script>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;browser=await chromium.launch();});
after(async()=>{await browser?.close();await new Promise(r=>server.close(r));});
async function geometry(page){return page.locator('.customer-document').evaluate(x=>{const r=x.getBoundingClientRect(),parent=x.closest('.customer-document-page-frame')?.getBoundingClientRect();return{layoutWidth:x.offsetWidth,layoutHeight:x.offsetHeight,width:r.width,height:r.height,left:r.left,right:r.right,frameHeight:parent?.height,frameWidth:parent?.width,columns:getComputedStyle(x.querySelector('.customer-document-line')).gridTemplateColumns.split(' ').length,heading:getComputedStyle(x.querySelector('.customer-document-line-head')).display,scrollWidth:document.documentElement.scrollWidth,viewport:innerWidth};});}

test('fixed paper scales with pane width without changing its table layout or enlarging',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1100}});
 try{await page.goto(base);for(const width of [1000,450,320,1000]){await page.getByRole('button',{name:'Pane '+width,exact:true}).click();await page.waitForFunction(()=>Math.abs(document.querySelector('.customer-document').getBoundingClientRect().width-Math.min(794,document.querySelector('.workorder-customer-documents').clientWidth))<1);const g=await geometry(page);assert.equal(g.layoutWidth,794);assert.equal(g.columns,4);assert.notEqual(g.heading,'none');assert.ok(Math.abs(g.width-Math.min(794,width))<1);assert.ok(Math.abs(g.frameHeight-g.height)<2);assert.ok(Math.abs(g.frameWidth-g.width)<2);assert.ok(g.layoutHeight>=1123);assert.ok(g.scrollWidth<=g.viewport);}}finally{await page.close();}
});

test('phone resize and long estimate/invoice preserve content and scaled scroll height',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:900}});
 try{await page.goto(base);await page.getByRole('button',{name:'Pane 320',exact:true}).click();await page.getByRole('button',{name:'Long document',exact:true}).click();await page.getByRole('button',{name:'Invoice',exact:true}).click();await page.getByText('Brake repair item 69',{exact:true}).waitFor();await page.waitForFunction(()=>{const x=document.querySelector('.customer-document'),p=x.closest('.customer-document-page-frame');return p&&Math.abs(p.getBoundingClientRect().height-x.getBoundingClientRect().height)<2;});const g=await geometry(page);assert.equal(g.layoutWidth,794);assert.equal(g.columns,4);assert.ok(g.layoutHeight>1123);assert.ok(g.scrollWidth<=390);await page.getByText('$487.00',{exact:true}).scrollIntoViewIfNeeded();assert.ok(await page.getByText('No payment requested.',{exact:true}).isVisible());await page.getByRole('button',{name:'Long document',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.customer-document').offsetHeight===1123);assert.ok((await geometry(page)).height<500);}finally{await page.close();}
});


test('billing settings preview retains canonical paper margins while scaling',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1100}});
 try{
  await page.goto(base);await page.getByRole('button',{name:'Pane 450',exact:true}).click();
  await page.locator('.workorder-customer-documents').evaluate(x=>{x.classList.add('commercial-profile-grid');x.style.display='block';});
  const padding=await page.locator('.customer-document').evaluate(x=>{const s=getComputedStyle(x);return[s.paddingTop,s.paddingRight,s.paddingBottom,s.paddingLeft];});
  assert.deepEqual(padding,['40px','40px','40px','40px']);
  const g=await geometry(page);assert.equal(g.layoutWidth,794);assert.ok(Math.abs(g.width-450)<1);assert.equal(g.columns,4);assert.ok(g.scrollWidth<=g.viewport);
 }finally{await page.close();}
});
