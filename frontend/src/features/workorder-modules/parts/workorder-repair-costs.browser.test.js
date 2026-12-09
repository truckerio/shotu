import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {chromium} from 'playwright';

async function pick(page,label,option) {
  await page.getByRole('button',{name:label}).click();
  await page.getByRole('option',{name:option}).click();
}

test('repair evidence retains retry data and requires a fresh review after a source change', async () => {
  const workorderId = randomUUID();
  const {outputFiles} = buildSync({stdin:{
    contents:`import {createRoot} from 'react-dom/client';
      import {WorkorderRepairCostsPanel} from './WorkorderRepairCostsPanel.jsx';
      createRoot(document.getElementById('root')).render(<WorkorderRepairCostsPanel workorderId="${workorderId}" />);`,
    resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx',
  },bundle:true,write:false,outfile:'/virtual/app.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'});
  const server = createServer((request,response)=>{
    if (request.url==='/app.js') {
      response.setHeader('content-type','text/javascript');
      response.end(outputFiles.find(file=>file.path.endsWith('.js')).contents);
    } else {
      response.setHeader('content-type','text/html');
      response.end('<div id="root"></div><script type="module" src="/app.js"></script>');
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:780}});
    page.setDefaultTimeout(4000);
    const attempts = [];
    const view = {version:0,writable:true,labor:[],events:[],sourceFingerprint:'a'.repeat(64)};
    await page.route(`**/api/workorders/${workorderId}/repair-costs`,async route=>{
      if (route.request().method()==='POST') {
        const command = route.request().postDataJSON();
        attempts.push(command);
        if (attempts.length===1) {
          await route.fulfill({status:503,json:{error:'Temporary failure'}});
          return;
        }
        if (command.kind==='review' && command.expectedSourceFingerprint!==view.sourceFingerprint) {
          await route.fulfill({status:409,json:{
            error:'Repair cost evidence changed. Reload it and review again.',code:'REPAIR_COST_SOURCE_CHANGED',
          }});
          return;
        }
        view.version+=1;
        view.events=[{...command,id:randomUUID(),sequence:view.version},...view.events];
      }
      await route.fulfill({json:view});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('Actual repair costs',{exact:true}).click();
    await pick(page,'Cost evidence action','Record outside repair bill line');
    await page.getByLabel('Vendor',{exact:true}).fill('Service vendor');
    await page.getByLabel('Posted bill number').fill('B-300');
    await page.getByLabel('Bill line identifier').fill('3');
    await page.getByLabel('This line covers outsourced repair services and excludes stock purchases.').check();
    await page.getByLabel('Net bill line amount before tax').fill('65');
    await page.getByLabel('Currency',{exact:true}).fill('USD');
    await page.getByLabel('Supporting document reference').fill('Vendor statement');
    await page.getByRole('button',{name:'Save evidence'}).click();
    await page.getByRole('alert').getByText('Temporary failure',{exact:false}).waitFor();
    assert.equal(await page.getByLabel('Posted bill number').inputValue(),'B-300');
    await page.getByRole('button',{name:'Save evidence'}).click();
    await page.getByRole('status').getByText('Cost evidence saved.',{exact:false}).waitFor();
    assert.deepEqual(attempts[0],attempts[1],'a retry uses the same idempotency ID and evidence');
    assert.equal(attempts[1].onlyOutsourcedServices,true);
    await page.reload();
    if (!await page.getByRole('button',{name:'Cost evidence action'}).isVisible()) await page.getByText('Actual repair costs',{exact:true}).click();
    await page.getByText('Service vendor, B-300, line 3',{exact:false}).waitFor();
    await pick(page,'Cost evidence action','Correct outside repair bill line');
    await pick(page,'Bill line to correct',/B-300/);
    await page.getByLabel('Corrected net amount before tax').fill('68.25');
    await page.getByLabel('Currency',{exact:true}).fill('USD');
    await page.getByLabel('Supporting document reference').fill('Checked original vendor statement');
    await page.getByRole('button',{name:'Save evidence'}).click();
    await page.getByText('Outside bill correction · 68.25 USD',{exact:false}).waitFor();
    assert.equal(attempts[2].correctsId,view.events[1].id);
    assert.equal(attempts[2].version,1);
    assert.equal(attempts[2].billReference,undefined);
    await pick(page,'Cost evidence action','Review cost coverage');
    const partsReview=page.getByLabel('All parts use is accounted for in actual inventory records.');
    const reviewReason=page.getByLabel('Review reference or reason');
    const saveReview=page.getByRole('button',{name:'Save coverage review',exact:true});
    const reload=page.getByRole('button',{name:'Reload evidence',exact:true});
    await partsReview.check();
    await reviewReason.fill('Verified these costs');
    view.sourceFingerprint='b'.repeat(64);
    await saveReview.click();
    await page.getByRole('alert').getByText('Repair cost evidence changed.',{exact:false}).waitFor();
    await pick(page,'Cost evidence action','Record outside repair bill line');
    await pick(page,'Cost evidence action','Review cost coverage');
    assert.equal(await saveReview.isDisabled(),true);
    assert.equal(await reload.isVisible(),true,'the stale review always retains its recovery action');
    await reload.click();
    await pick(page,'Cost evidence action','Review cost coverage');
    assert.equal(await partsReview.isChecked(),false);
    await partsReview.check();
    await reviewReason.fill('Verified the reloaded costs');
    await saveReview.click();
    await page.getByRole('status').getByText('Cost coverage review saved.',{exact:true}).waitFor();
    assert.equal(attempts[3].expectedSourceFingerprint,'a'.repeat(64));
    assert.equal(attempts[4].expectedSourceFingerprint,'b'.repeat(64));


  } finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
