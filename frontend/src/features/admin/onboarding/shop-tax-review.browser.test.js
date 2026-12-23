import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

test('shop tax review isolates saved, incomplete and stale shops and applies only reviewed proposals', async t => {
  const { outputFiles } = buildSync({
    stdin: { resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx', contents: `
      import {createRoot} from 'react-dom/client';
      import ShopTaxReview from './ShopTaxReview.jsx';
      const root = createRoot(document.getElementById('root'));
      const locations = ['Chino','Phoenix','Pomona','Saved','Stale','Unavailable','Archived','Invalidated'].map((name,i)=>({
        name, id:String(i), companyId:'company', address:i===2?'':'100 Main Street, Test City, CA 91710',
        taxSetup:[1,6,7].includes(i)?{version:2,mode:'automatic',provider:null}:{version:0},
        history:i===7?[{profileVersionId:'invalidated'}]:[],
        saved:i===6?{name:'Archived',validity:'needs_review'}:i===3?{name:'Existing',scope:'company_default',validity:'ready'}:null
      }));
      window.changeShop = () => {locations[0]={...locations[0],address:'500 Changed St, Test City, CA 91710'};render()};
      function render(){root.render(<ShopTaxReview locations={[...locations]} onRefresh={()=>{}} onEdit={l=>window.edited=l.id} onDone={()=>{}}/>);}
      render();
    ` },
    bundle: true, write: false, outfile: '/virtual/tax.js', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(10000);
    const previews = [], applies = [];
    await page.route('http://localhost/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="/tax.css"><div id="root"></div><script type="module" src="/tax.js"></script>' });
      const asset = outputFiles.find(f=>f.path.endsWith(path));
      if (asset) return route.fulfill({ contentType: path.endsWith('.css')?'text/css':'text/javascript', body: Buffer.from(asset.contents) });
      const shop = path.split('/')[4];
      const body = route.request().postDataJSON();
      if (path.endsWith('/preview')) {
        previews.push({shop,body});
        if (shop==='5') return route.fulfill({status:409,json:{code:'provider_unavailable',error:'Provider unavailable'}});
        return route.fulfill({json:{proposal:{
          kind:'automatic',address:shop==='4'?'200 New St, Test City, CA 91710':'100 Main Street, Test City, CA 91710',
          repairRules:{part:{replacement_part:'taxable'},labor:{ordinary_repair:'non_taxable'}},
          capability:'signed'+shop,expiresAt:new Date(Date.now()+600000).toISOString(),defaultTransactionContext:body.defaultTransactionContext,
          profile:{mode:'automatic',jurisdiction:'CA',components:[{name:'State',rate:'6.25'},{name:'City',rate:'2'}]},
        }}});
      }
      if (path.endsWith('/apply')) {
        applies.push({shop,body});
        if (applies.length===1) return route.abort();
        if (applies.length===3) return route.fulfill({status:409,json:{code:'LOCATION_TAX_PREVIEW_EXPIRED',error:'Preview the rate again.'}});
        return route.fulfill({json:{location:{id:shop,companyId:'company',taxSetup:{version:1},saved:{name:'Saved tax'}}}});
      }
      return route.abort();
    });
    await page.goto('http://localhost/');
    const button = name => page.getByRole('button',{name,exact:true});
    const select = name => page.getByLabel('Review taxes for '+name,{exact:true});
    await page.getByLabel('Standard customer repairs',{exact:true}).check();
    await button('Find taxes for all shops').click();
    await select('Chino').waitFor();
    await page.getByText(/Tax lookup unavailable/).waitFor();
    assert.deepEqual(previews.map(p=>p.shop).sort(),['0','1','4','5']);
    assert.ok(previews.every(p=>p.body.defaultTransactionContext==='ordinary_retail_repair' && p.body.expectedVersion===(p.shop==='1'?2:0) && p.body.postalCode==='91710' && !('address' in p.body)));
    assert.equal(await page.getByLabel(/Review taxes for/).count(),2);
    assert.equal(await select('Phoenix').isChecked(),false);
    await page.locator('summary').first().click();
    await page.getByText('Ordinary repair labor · Not taxable',{exact:true}).first().waitFor();
    await page.getByText('Replacement parts · Taxable',{exact:true}).first().waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await select('Chino').check();
    await page.evaluate(()=>window.changeShop());
    await select('Chino').waitFor({state:'detached'});
    await select('Phoenix').check();
    assert.equal(applies.length,0);
    await button('Apply to 1 reviewed shop').click();
    await page.getByText(/Check the saved setup/).waitFor();
    await button('Retry saving Phoenix').click();
    await page.getByText('Tax setup saved.',{exact:true}).waitFor();
    assert.equal(applies.length,2);
    assert.deepEqual(applies[0],applies[1]);
    assert.equal(applies[0].shop,'1');
    assert.equal(applies[0].body.expectedVersion,2);
    assert.equal(applies[0].body.capability,'signed1');
    assert.ok(applies[0].body.idempotencyKey);
    await page.reload();
    await button('Find taxes for all shops').click();
    await select('Phoenix').check();
    await button('Discard previews').click();
    await select('Phoenix').waitFor({state:'detached'});
    assert.equal(applies.length,2);
    assert.equal(previews.at(-1).body.defaultTransactionContext,'review_required');
    await button('Find taxes for all shops').click();
    await select('Chino').check();
    await select('Phoenix').check();
    await button('Apply to 2 reviewed shops').click();
    await page.getByText(/Saved 1 of 2/).waitFor();
    await page.getByText('Preview the rate again.').waitFor();
    assert.deepEqual(applies.slice(-2).map(a=>a.shop),['0','1']);
    await button('Retry lookup for Chino').click();
    await select('Chino').waitFor();
    assert.equal(await select('Chino').isChecked(),false);
    assert.equal(await select('Phoenix').count(),0);
    assert.equal(applies.length,4);
    await button('Manage taxes for Pomona').click();
    assert.equal(await page.evaluate(()=>window.edited),'2');
    await page.close();
  }
});
