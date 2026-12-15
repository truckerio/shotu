import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

async function setup(mode, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'renderer-contract-'));
  const fixture = join(root, 'child.cjs');
  await writeFile(fixture, `const fs=require('node:fs');const mode=process.argv[2];const args=process.argv.slice(3);const pdf=args.find(a=>a.startsWith('--print-to-pdf=')).slice(15);if(mode==='graceful'||mode==='graceful-valid'||mode==='graceful-truncated'){if(mode==='graceful-valid')fs.writeFileSync(pdf,'%PDF-1.7\\ncomplete\\n%%EOF\\n');if(mode==='graceful-truncated')fs.writeFileSync(pdf,'%PDF-1.7\\npartial');process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);}else if(mode==='delayed'){setTimeout(()=>fs.writeFileSync(pdf,'%PDF-1.7\\ncomplete\\n%%EOF\\n'),300);}else if(mode==='timeout-valid'){fs.writeFileSync(pdf,'%PDF-1.7\\ncomplete\\n%%EOF\\n');setTimeout(()=>{},10000);}else if(mode==='timeout'){setTimeout(()=>{},10000);}else if(mode==='nonzero'){console.error('private /secret/customer path');process.exitCode=2;}else if(mode==='valid'||mode==='nonzero-valid'){fs.writeFileSync(pdf,'%PDF-1.7\\nfixture\\n%%EOF\\n');if(mode==='nonzero-valid')process.exitCode=2;}else if(mode==='invalid'){fs.writeFileSync(pdf,'not PDF');}else if(mode==='truncated'){fs.writeFileSync(pdf,'%PDF-1.7\\npartial');}`);
  const profiles=[];
  const processes={active:0,max:0,order:[],errors:[]};
  const execFileImpl = (_command, args, childOptions, callback) => { profiles.push(args.find(arg=>arg.startsWith('--user-data-dir='))); processes.active++;processes.max=Math.max(processes.max,processes.active);processes.order.push(args.at(-1)); return execFile(process.execPath, [fixture, options.childModes?.[processes.order.length-1] || mode, ...args], childOptions, (error,stdout,stderr)=>{processes.active--;processes.errors.push(error);callback(error,stdout,stderr);}); };
  const logs = [];
  const { createHtmlToPdfRenderer } = await import('./html-to-pdf.js');
  const render = createHtmlToPdfRenderer({ tempDir:root, executable:process.execPath, execFileImpl, logger:entry=>logs.push(entry), ...options });
  const html = join(root,'input.html'), pdf = join(root,'output.pdf');
  await writeFile(html,'<!doctype html><body>QA</body>');
  return {root,html,pdf,render,logs,profiles,processes,close:()=>rm(root,{recursive:true,force:true})};
}

test('successful child exit without PDF rejects at the canonical renderer boundary', async () => {
  const f=await setup('missing');
  try { await assert.rejects(f.render(f.html,f.pdf), error=>error.code==='PDF_RENDER_FAILED' && error.diagnostics.exitCode===0 && error.diagnostics.outputStatus==='missing'); }
  finally {await f.close();}
});

for (const mode of ['invalid','truncated','nonzero','nonzero-valid','timeout']) test(`renderer rejects ${mode} output and cleans its workspace`, async () => {
  const f=await setup(mode,mode==='timeout'?{timeoutMs:200}:{});
  try {
    await assert.rejects(f.render(f.html,f.pdf), error=>error.code==='PDF_RENDER_FAILED' && !error.message.includes('/secret'));
    assert.deepEqual((await readdir(f.root)).sort(),['child.cjs','input.html']);
    assert.equal(f.logs.length,1);
    assert.equal(f.logs[0].type,'pdf_render_failed');
    assert.ok(!JSON.stringify(f.logs).includes(f.root));
    assert.ok(!JSON.stringify(f.logs).includes('/secret'));
    if(mode==='nonzero'||mode==='nonzero-valid') assert.equal(f.logs[0].exitCode,2);
    if(mode==='nonzero-valid') assert.equal(f.logs[0].outputStatus,'valid');
    if(mode==='invalid'||mode==='truncated') assert.equal(f.logs[0].outputStatus,'invalid');
    if(mode==='timeout') assert.equal(f.logs[0].timedOut,true);
  } finally {await f.close();}
});

test('failed render preserves preexisting files instead of accepting stale output', async () => {
  const f=await setup('missing');
  try { await writeFile(f.pdf,'%PDF-1.7\nstale\n%%EOF\n'); await assert.rejects(f.render(f.html,f.pdf),e=>e.code==='PDF_RENDER_FAILED'); assert.match(await readFile(f.pdf,'utf8'),/stale/); }
  finally {await f.close();}
});

test('concurrent render calls use separate profiles and return valid complete PDFs', async () => {
  const f=await setup('valid');
  try {
    await Promise.all([0,1,2].map(async i=>{const pdf=join(f.root,`out-${i}.pdf`);await f.render(f.html,pdf);assert.match(await readFile(pdf,'utf8'),/^%PDF-[\s\S]*%%EOF\s*$/);}));
    assert.ok(!(await readdir(f.root)).some(name=>name.startsWith('chrome-')));
    assert.deepEqual(f.logs,[]);
    assert.equal(new Set(f.profiles).size,3);
  } finally {await f.close();}
});

test('cleanup failure does not replace the primary renderer failure', async () => {
  const f=await setup('missing',{remove:async()=>{throw new Error('private cleanup path');}});
  try {await assert.rejects(f.render(f.html,f.pdf),e=>e.code==='PDF_RENDER_FAILED' && e.diagnostics.outputStatus==='missing');assert.equal(f.logs[0].cleanupFailed,true);}
  finally {await f.close();}
});

test('valid new output replaces a preexisting destination only after completion', async () => {
  const f=await setup('valid');
  try {await writeFile(f.pdf,'old PDF');await f.render(f.html,f.pdf);assert.match(await readFile(f.pdf,'utf8'),/^%PDF-[\s\S]*%%EOF\s*$/);assert.ok(!(await readdir(f.root)).some(name=>name.startsWith('.pdf-render-')));}
  finally {await f.close();}
});

test('profile cleanup failure cannot turn a valid render into an unavailable export', async () => {
  const f=await setup('valid',{remove:async()=>{throw new Error('private cleanup path');}});
  try {await f.render(f.html,f.pdf);assert.match(await readFile(f.pdf,'utf8'),/%%EOF/);assert.equal(f.logs[0].type,'pdf_render_cleanup_failed');assert.ok(!JSON.stringify(f.logs).includes('private cleanup path'));}
  finally {await f.close();}
});

test('deadline SIGTERM followed by graceful exit zero still rejects and records timeout', async () => {
  const f=await setup('graceful',{timeoutMs:1000});
  try {await assert.rejects(f.render(f.html,f.pdf),e=>e.code==='PDF_RENDER_FAILED' && e.diagnostics.timedOut===true && e.diagnostics.exitCode===0);assert.equal(f.processes.errors[0],null);assert.equal(f.logs[0].outputStatus,'missing');}
  finally {await f.close();}
});

test('one shared renderer starts FIFO subprocesses with peak concurrency one', async () => {
  const f=await setup('delayed');
  try {
    const calls=[0,1,2].map(async i=>{const html=join(f.root,`input-${i}.html`);await writeFile(html,'QA');return {html,pdf:join(f.root,`output-${i}.pdf`)};});
    const inputs=await Promise.all(calls);await Promise.all(inputs.map(({html,pdf})=>f.render(html,pdf)));
    assert.equal(f.processes.max,1);assert.deepEqual(f.processes.order,inputs.map(({html})=>pathToFileURL(html).href));
  }finally{await f.close();}
});

test('a failed active render releases its slot for the next queued render', async () => {
  const f=await setup('nonzero',{childModes:['nonzero','valid']});
  try {const results=await Promise.allSettled([0,1].map(i=>f.render(f.html,join(f.root,`failure-${i}.pdf`))));assert.deepEqual(results.map(result=>result.status),['rejected','fulfilled']);assert.equal(f.processes.order.length,2);assert.equal(f.processes.max,1);assert.match(await readFile(join(f.root,'failure-1.pdf'),'utf8'),/%%EOF/);}
  finally{await f.close();}
});

test('queue capacity rejects excess work before creating a profile or spawning', async () => {
  const f=await setup('delayed',{maxPending:1});
  try {
    const first=f.render(f.html,join(f.root,'first.pdf'));const second=f.render(f.html,join(f.root,'second.pdf'));
    await assert.rejects(f.render(f.html,join(f.root,'excess.pdf')),e=>e.code==='PDF_RENDER_FAILED'&&e.diagnostics.reason==='queue_full');
    await Promise.all([first,second]);assert.equal(f.profiles.length,2);
  }finally{await f.close();}
});

test('expired queue entries are removed and never start a subprocess', async () => {
  const f=await setup('delayed',{queueWaitMs:50});
  try {
    const first=f.render(f.html,join(f.root,'first.pdf'));
    await assert.rejects(f.render(f.html,join(f.root,'expired.pdf')),e=>e.code==='PDF_RENDER_FAILED'&&e.diagnostics.reason==='queue_wait_timeout');
    await first;assert.equal(f.profiles.length,1);
    await f.render(f.html,join(f.root,'later.pdf'));assert.equal(f.profiles.length,2);
  }finally{await f.close();}
});

test('real Chrome gracefully interrupted at a short deadline cannot report success', async t => {
  const {chromeExecutable,createHtmlToPdfRenderer}=await import('./html-to-pdf.js');
  const {promisify}=await import('node:util');const chrome=chromeExecutable();
  try {await promisify(execFile)(chrome,['--version']);}catch{t.skip('Chrome is required for real deadline coverage');return;}
  const root=await mkdtemp(join(tmpdir(),'chrome-deadline-'));
  try {
    const html=join(root,'input.html');await writeFile(html,'<!doctype html><script>while(true){}</script>');
    const render=createHtmlToPdfRenderer({tempDir:root,executable:chrome,timeoutMs:300,logger:()=>{}});
    await assert.rejects(render(html,join(root,'output.pdf')),e=>e.code==='PDF_RENDER_FAILED' && e.diagnostics.timedOut===true);
    assert.deepEqual(await readdir(root),['input.html']);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('complete PDF written before deadline shutdown is delivered with safe timeout diagnostics', async () => {
  const f=await setup('graceful-valid',{timeoutMs:1000});
  try {
    await f.render(f.html,f.pdf);
    assert.match(await readFile(f.pdf,'utf8'),/^%PDF-[\s\S]*%%EOF\s*$/);
    assert.equal(f.processes.errors[0],null);
    assert.equal(f.logs[0].type,'pdf_render_deadline_completed');
    assert.equal(f.logs[0].timedOut,true);assert.equal(f.logs[0].outputStatus,'valid');
    assert.ok(!JSON.stringify(f.logs).includes(f.root));
  }finally{await f.close();}
});

test('truncated PDF at graceful deadline shutdown still rejects', async () => {
  const f=await setup('graceful-truncated',{timeoutMs:1000});
  try {await assert.rejects(f.render(f.html,f.pdf),e=>e.code==='PDF_RENDER_FAILED' && e.diagnostics.timedOut && e.diagnostics.outputStatus==='invalid');}
  finally{await f.close();}
});

test('complete PDF remains deliverable when deadline termination reports SIGTERM', async () => {
  const f=await setup('timeout-valid',{timeoutMs:1000});
  try {
    await f.render(f.html,f.pdf);assert.match(await readFile(f.pdf,'utf8'),/%%EOF/);
    assert.equal(f.processes.errors[0].signal,'SIGTERM');
    assert.equal(f.logs[0].type,'pdf_render_deadline_completed');assert.equal(f.logs[0].timedOut,true);
  }finally{await f.close();}
});

test('default budgets deliver measured 18.264s renders after more than 30s of queue wait', async t => {
  const {createHtmlToPdfRenderer}=await import('./html-to-pdf.js');
  const root=await mkdtemp(join(tmpdir(),'pdf-measured-budget-'));
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const starts=[];const awaiting=[];const logs=[];let requests=[];
  const nextStart=()=>new Promise(resolve=>awaiting.push(resolve));
  const execFileImpl=(_command,args,options,callback)=>{
    const child={killed:false};
    const output=args.find(arg=>arg.startsWith('--print-to-pdf=')).slice(15);
    let completion;
    const deadline=setTimeout(()=>{clearTimeout(completion);child.killed=true;const error=Object.assign(new Error('deadline'),{killed:true,signal:'SIGTERM',code:null});callback(error,'','');},options.timeout);
    completion=setTimeout(()=>{
      clearTimeout(deadline);
      writeFile(output,'%PDF-1.7\nmeasured completion\n%%EOF\n').then(()=>callback(null,'',''),error=>callback(error,'',''));
    },18_264);
    starts.push(Date.now());awaiting.shift()?.();return child;
  };
  try {
    const html=join(root,'input.html');await writeFile(html,'QA');
    const render=createHtmlToPdfRenderer({tempDir:root,execFileImpl,logger:event=>logs.push(event)});
    let started=nextStart();
    requests=[0,1,2].map(i=>render(html,join(root,`output-${i}.pdf`)));
    requests.forEach(request=>request.catch(()=>{}));
    for(let i=0;i<requests.length;i++){
      await started;
      const next=i<requests.length-1?nextStart():null;
      t.mock.timers.tick(18_264);
      await requests[i];
      started=next;
    }
    assert.deepEqual(starts,[0,18_264,36_528]);
    assert.deepEqual(logs,[]);
    for(let i=0;i<requests.length;i++)assert.match(await readFile(join(root,`output-${i}.pdf`),'utf8'),/%%EOF/);
  }finally{t.mock.timers.runAll();await Promise.allSettled(requests);t.mock.timers.reset();await rm(root,{recursive:true,force:true});}
});
