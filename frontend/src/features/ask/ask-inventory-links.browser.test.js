import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const companyId = "00000000-0000-4000-8000-000000000001";
const location = { id: "00000000-0000-4000-8000-000000000002", name: "QA shop", companyId };
const part = { catalogPartId: "00000000-0000-4000-8000-000000000003", companyId, trackingMode: "serialized",
  partNumber: "QA-1", description: "Test part", uomCode: "ea", issues: [],
  locations: [{locationId: location.id, locationName: location.name, quantityOnHand: 1}] };
const supplier = {id: "00000000-0000-4000-8000-000000000004", name: "QA vendor", contact: "555-0100"};
const unit = {id: "00000000-0000-4000-8000-000000000005", serialNumber: "QA-UNIT", status: "in_stock",
  locationId: location.id, catalogPartId: part.catalogPartId, events: []};
const receipt = {id:"00000000-0000-4000-8000-000000000006",kind:"receipt",locationId:location.id,
  locationName:location.name,invoiceStatus:"added",reference:"QA delivery",status:"posted",
  receiptLines:[{partNumber:"QA-1",quantity:"1.250",unit:"gal"}]};
let browser, bundle;
before(async () => {
  bundle = buildSync({stdin:{contents:`
    import {createRoot} from "react-dom/client";
    import {InventoryWorkspace} from "../inventory/InventoryWorkspace.jsx";
    createRoot(document.getElementById("root")).render(<InventoryWorkspace/>);
  `,resolveDir:fileURLToPath(new URL(".", import.meta.url)),loader:"jsx"}, bundle:true, write:false, outfile:"/virtual/test.js",
  format:"esm", logLevel:"error", jsx:"automatic", define:{"process.env.NODE_ENV":'"test"'}}).outputFiles.find(file=>file.path.endsWith(".js")).text;
  browser = await chromium.launch();
});
after(async () => browser?.close());

for (const width of [390, 1440]) for (const kind of ["supplier", "unit", "receipt"]) {
  test(`Ask opens the exact ${kind} in Inventory at ${width}px`, async t => {
    const page = await browser.newPage({viewport:{width,height:850}});
    t.after(()=>page.close());
    const requests = [], errors = [];
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("http://qa.test/**", route=>{
      const url = new URL(route.request().url());
      if(url.pathname==="/")return route.fulfill({contentType:"text/html",body:'<div id="root"></div>'});
      requests.push(url);
      const empty = {items:[],page:1,total:0,pageCount:1};
      const data = {
        [`/api/office/inventory/inbound/${receipt.id}`]:{item:receipt},
        "/api/office/template":{locations:[{location}]},
        "/api/office/inventory/browse-locations":{locations:[location]},
        "/api/office/inventory/stock":{...empty,items:[part],total:1},
        "/api/office/inventory/purchasing":{...empty,suppliers:[supplier],filteredSupplier:supplier},
        [`/api/office/inventory/parts/${part.catalogPartId}/locations/${location.id}/units`]:{part,location:part.locations[0],units:[unit]},
        [`/api/office/inventory/units/${unit.id}`]:unit
      };
      if (url.pathname.endsWith("/commercial")) return route.fulfill({status:404,json:{message:"No commercial details"}});
      return route.fulfill({json:data[url.pathname]||empty});
    });
    const query = kind === "receipt" ? {inventorySection:"inbound",receiptId:receipt.id,taskLocation:location.id} : kind === "supplier" ? {inventorySection:"purchases",supplierId:supplier.id} :
      {inventorySection:"stock",partId:part.catalogPartId,taskLocation:location.id,serialUnitId:unit.id};
    await page.goto("http://qa.test/?"+new URLSearchParams({view:"inventory",companyId,...query}));
    await page.addScriptTag({type:"module",content:bundle});
    if(kind==="receipt") {
      const detail = page.getByRole("region",{name:"Stock receipt"});
      await detail.waitFor({timeout:2000});
      assert.match(await detail.innerText(),/QA delivery[\s\S]*QA-1[\s\S]*1.25 gal/);
      return;
    }
    const detail = page.locator(kind==="supplier"?'[aria-label="Supplier details"]':'.inventory-unit-header');
    await detail.waitFor({timeout:3000}).catch(async error=>{ t.diagnostic((await page.locator("body").innerText()).slice(0,450)); throw error; });
    assert.deepEqual(errors, []);
    assert.match(await detail.innerText(),kind==="supplier"?/QA vendor.*555-0100/s:/QA-UNIT/);
    if(kind==="supplier") assert.ok(requests.some(url=>url.pathname.endsWith("/purchasing") && url.searchParams.get("supplierId")===supplier.id));
    else {
      await page.getByRole("button",{name:"Serialized units",exact:true}).click();
      await detail.waitFor({state:"detached",timeout:2000});
    }
  });
}
