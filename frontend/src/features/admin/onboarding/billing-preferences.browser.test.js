import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

test("billing on mobile requires explicit approval to fill rates, clears it on changes and resumes terms",async()=>{
  const {outputFiles}=buildSync({
    stdin:{ contents:`import {createRoot} from 'react-dom/client';
      import BillingPreferences from './BillingPreferences.jsx';
      createRoot(document.querySelector('main')).render(<BillingPreferences companyId="a" locations={[{name:'One',id:'x'},{name:'Two',id:'y'}]}
        onBusyChange={value=>document.body.dataset.busy=String(value)}
        onDone={()=>document.body.dataset.saved='yes'} />)`,
      resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},
    bundle:true,write:false,outfile:'/virtual/preferences.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'
  });
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(5000);
    let preferences=null,saved=null;
    await page.route("**/*",route=>{
      const request=route.request();
      if(request.url().includes("/api/")) {
        if(request.method()==="PUT"){
          saved=request.postDataJSON();
          const {companyId,expectedVersion,fillMissing,idempotencyKey,...draft}=saved;
          preferences={...draft,version:1};
        }
        return route.fulfill({json:{preferences,defaults:{invoiceTerms:"Net 15"},eligible:{labor:2,parts:4,shops:2,token:"review"}}});
      }
      const file=outputFiles.find(f=>request.url().endsWith(f.path.split("/").at(-1)));
      return file?route.fulfill({body:file.text,contentType:file.path.endsWith("css")?"text/css":"text/javascript"}):
        route.fulfill({contentType:"text/html",body:'<link rel="stylesheet" href="preferences.css"><main></main><script type="module" src="preferences.js"></script>'});
    });
    await page.goto("http://127.0.0.1/");
    const rate=page.getByLabel("Hourly labor rate (USD)");
    await rate.fill("90");
    const fill=page.getByRole("checkbox",{name:/Fill missing prices/});
    assert.equal(await fill.isChecked(),false);
    await fill.check();
    await rate.fill("100");
    assert.equal(await fill.isChecked(),false);
    await page.getByRole("checkbox",{name:/same labor rate/}).uncheck();
    await page.getByLabel("Two",{exact:true}).fill("120");
    await page.getByRole("button",{name:"Save and continue"}).click();
    await page.locator("body[data-saved=yes][data-busy=false]").waitFor();
    assert.equal(saved.fillMissing,undefined);
    assert.deepEqual(saved.locationLaborRates,{y:"120"});
    assert.equal(saved.invoiceTerms,"Net 15");
    await page.reload();
    await page.getByLabel("Two",{exact:true}).waitFor();
    assert.equal(await rate.inputValue(),"100");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await fill.check();
    await page.getByRole("button",{name:"Save and fill missing prices"}).click();
    await page.locator("body[data-saved=yes]").waitFor();
    assert.equal(saved.fillMissing,"review");
    assert.equal(saved.expectedVersion,1);
  } finally {await browser.close();}
});
